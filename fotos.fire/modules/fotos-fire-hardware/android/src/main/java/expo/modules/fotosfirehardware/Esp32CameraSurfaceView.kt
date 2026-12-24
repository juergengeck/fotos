package expo.modules.fotosfirehardware

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.util.Log
import android.view.View
import android.widget.FrameLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Multi-feed, zero-disk, zero-JS-bridge MJPEG frame router driving N concurrent
 * [Esp32CameraSurfaceView] instances keyed by `feedId`.
 *
 * Each feed channel maintains its own 1-slot latest-frame mailbox and 3-slot
 * reusable `ARGB_8888` Bitmap ring buffer (eliminating per-frame allocations and
 * preventing HWUI RenderThread races), while decoding off-thread on a bounded pool.
 */
object Esp32LiveFrameSink {
    private const val TAG = "FotosFireCam"
    const val DEFAULT_FEED_ID = "default"
    private const val RING_SLOTS = 3

    private val threadCounter = AtomicInteger(1)
    private val decodePool = Executors.newFixedThreadPool(2) { r ->
        Thread(r, "FotosFireEsp32Render-${threadCounter.getAndIncrement()}").apply {
            isDaemon = true
            priority = Thread.NORM_PRIORITY + 1
        }
    }

    private class FeedRenderChannel(val feedId: String) {
        val activeView = AtomicReference<Esp32CameraSurfaceView?>(null)
        val pendingJpeg = AtomicReference<ByteArray?>(null)
        val renderScheduled = AtomicBoolean(false)

        private val ringLock = Any()
        private val ringBitmaps = arrayOfNulls<Bitmap>(RING_SLOTS)
        private val ringWidths = IntArray(RING_SLOTS)
        private val ringHeights = IntArray(RING_SLOTS)
        private var nextSlot = 0

        @Volatile
        var currentFrontBitmap: Bitmap? = null

        private var statsWindowStartMs: Long = 0L
        private var statsDecodedFrames: Int = 0
        private var statsDecodeNs: Long = 0L
        private var totalDecodedFrames: Long = 0L

        fun attachView(view: Esp32CameraSurfaceView) {
            activeView.set(view)
            currentFrontBitmap?.let { view.presentBitmap(it) }
            if (pendingJpeg.get() != null) {
                scheduleDecode()
            }
        }

        fun detachView(view: Esp32CameraSurfaceView) {
            activeView.compareAndSet(view, null)
        }

        fun submitJpeg(buffer: ByteArray, offset: Int, length: Int) {
            if (length < 4) return
            val copy = ByteArray(length)
            System.arraycopy(buffer, offset, copy, 0, length)
            pendingJpeg.set(copy)
            scheduleDecode()
        }

        fun clear() {
            pendingJpeg.set(null)
            currentFrontBitmap = null
            activeView.get()?.presentBitmap(null)
            decodePool.execute {
                synchronized(ringLock) {
                    for (i in 0 until RING_SLOTS) {
                        ringBitmaps[i]?.recycle()
                        ringBitmaps[i] = null
                        ringWidths[i] = 0
                        ringHeights[i] = 0
                    }
                    nextSlot = 0
                    statsWindowStartMs = 0L
                    statsDecodedFrames = 0
                    statsDecodeNs = 0L
                    totalDecodedFrames = 0L
                }
            }
        }

        private fun scheduleDecode() {
            if (!renderScheduled.compareAndSet(false, true)) return
            decodePool.execute {
                try {
                    while (true) {
                        val jpeg = pendingJpeg.getAndSet(null) ?: break
                        decodeAndPresent(jpeg)
                    }
                } finally {
                    renderScheduled.set(false)
                    if (pendingJpeg.get() != null) {
                        scheduleDecode()
                    }
                }
            }
        }

        private fun decodeIntoSlotLocked(slot: Int, jpeg: ByteArray): Bitmap? {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, bounds)
            val w = bounds.outWidth
            val h = bounds.outHeight
            if (w <= 0 || h <= 0) return null

            val reuse = ringBitmaps[slot]
            if (reuse != null && !reuse.isRecycled && ringWidths[slot] == w && ringHeights[slot] == h) {
                val reuseOpts = BitmapFactory.Options().apply {
                    inBitmap = reuse
                    inMutable = true
                    inSampleSize = 1
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                try {
                    val decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, reuseOpts)
                    if (decoded != null) return decoded
                } catch (_: IllegalArgumentException) {
                    // Dimensions or format changed; allocate a fresh slot bitmap below.
                }
            }

            ringBitmaps[slot]?.recycle()
            ringBitmaps[slot] = null
            ringWidths[slot] = 0
            ringHeights[slot] = 0

            val freshOpts = BitmapFactory.Options().apply {
                inMutable = true
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            val fresh = try {
                BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, freshOpts)
            } catch (_: Throwable) {
                null
            }
            if (fresh != null) {
                ringBitmaps[slot] = fresh
                ringWidths[slot] = fresh.width
                ringHeights[slot] = fresh.height
            }
            return fresh
        }

        private fun decodeAndPresent(jpeg: ByteArray) {
            val view = activeView.get() ?: return
            val t0 = System.nanoTime()
            val bmp = synchronized(ringLock) {
                val slot = nextSlot
                nextSlot = (nextSlot + 1) % RING_SLOTS
                decodeIntoSlotLocked(slot, jpeg)
            } ?: return
            val t1 = System.nanoTime()

            currentFrontBitmap = bmp
            view.presentBitmap(bmp)

            totalDecodedFrames += 1
            statsDecodedFrames += 1
            statsDecodeNs += (t1 - t0)

            val nowMs = System.currentTimeMillis()
            if (statsWindowStartMs == 0L) {
                statsWindowStartMs = nowMs
            } else if (nowMs - statsWindowStartMs >= 4000L && statsDecodedFrames > 0) {
                val elapsedSec = (nowMs - statsWindowStartMs) / 1000.0
                val fps = statsDecodedFrames / elapsedSec
                val avgDecodeMs = (statsDecodeNs / statsDecodedFrames) / 1_000_000.0
                Log.i(
                    TAG,
                    String.format(
                        "GpuView[%s]: %.1f fps (%dx%d), decode=%.2fms, total=%d",
                        feedId, fps, bmp.width, bmp.height, avgDecodeMs, totalDecodedFrames
                    )
                )
                statsWindowStartMs = nowMs
                statsDecodedFrames = 0
                statsDecodeNs = 0L
            }
        }
    }

    private val channels = ConcurrentHashMap<String, FeedRenderChannel>()

    private fun channelFor(feedId: String?): FeedRenderChannel {
        val key = feedId?.takeIf { it.isNotBlank() } ?: DEFAULT_FEED_ID
        return channels.getOrPut(key) { FeedRenderChannel(key) }
    }

    fun attachView(feedId: String?, view: Esp32CameraSurfaceView) {
        channelFor(feedId).attachView(view)
    }

    fun detachView(feedId: String?, view: Esp32CameraSurfaceView) {
        val key = feedId?.takeIf { it.isNotBlank() } ?: DEFAULT_FEED_ID
        channels[key]?.detachView(view)
    }

    fun submitJpeg(feedId: String?, buffer: ByteArray, offset: Int, length: Int) {
        channelFor(feedId).submitJpeg(buffer, offset, length)
    }

    fun clear(feedId: String? = null) {
        if (feedId == null) {
            for (ch in channels.values) {
                ch.clear()
            }
            channels.clear()
        } else {
            val key = feedId.takeIf { it.isNotBlank() } ?: DEFAULT_FEED_ID
            channels.remove(key)?.clear()
        }
    }
}

/**
 * Hardware-accelerated GPU canvas view for zero-disk direct LAN QuicVC MJPEG playback.
 * Supports multiple concurrent instances via the `feedId` prop.
 */
class Esp32CameraSurfaceView(
    context: Context,
    appContext: AppContext
) : ExpoView(context, appContext) {

    private class GpuFrameCanvas(context: Context) : View(context) {
        @Volatile
        var frameBitmap: Bitmap? = null

        @Volatile
        var logTagFeedId: String = Esp32LiveFrameSink.DEFAULT_FEED_ID

        private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        private val srcRect = Rect()
        private val dstRect = Rect()
        private var drawFrames = 0
        private var drawNs = 0L
        private var drawWindowStartMs = 0L

        override fun onDraw(canvas: Canvas) {
            val t0 = System.nanoTime()
            canvas.drawColor(Color.BLACK)
            val bmp = frameBitmap
            if (bmp != null && !bmp.isRecycled && width > 0 && height > 0 && bmp.width > 0 && bmp.height > 0) {
                val scale = minOf(width.toFloat() / bmp.width.toFloat(), height.toFloat() / bmp.height.toFloat())
                val dw = (bmp.width * scale).toInt()
                val dh = (bmp.height * scale).toInt()
                val left = (width - dw) / 2
                val top = (height - dh) / 2
                srcRect.set(0, 0, bmp.width, bmp.height)
                dstRect.set(left, top, left + dw, top + dh)
                canvas.drawBitmap(bmp, srcRect, dstRect, paint)
            }
            val dt = System.nanoTime() - t0
            drawFrames += 1
            drawNs += dt
            val nowMs = System.currentTimeMillis()
            if (drawWindowStartMs == 0L) {
                drawWindowStartMs = nowMs
            } else if (nowMs - drawWindowStartMs >= 4000L && drawFrames > 0) {
                val fps = drawFrames / ((nowMs - drawWindowStartMs) / 1000.0)
                val avgDrawMs = (drawNs / drawFrames) / 1_000_000.0
                Log.i(
                    "FotosFireCam",
                    String.format(
                        "GpuView[%s] onDraw: %.1f fps, draw=%.2fms (hwAccel=%b)",
                        logTagFeedId, fps, avgDrawMs, canvas.isHardwareAccelerated
                    )
                )
                drawWindowStartMs = nowMs
                drawFrames = 0
                drawNs = 0L
            }
        }
    }

    private val frameCanvas = GpuFrameCanvas(context)
    private var boundFeedId: String = Esp32LiveFrameSink.DEFAULT_FEED_ID
    private var isWindowAttached = false

    init {
        setBackgroundColor(Color.BLACK)
        addView(
            frameCanvas,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
    }

    fun setFeedId(nextFeedId: String?) {
        val normalized = nextFeedId?.takeIf { it.isNotBlank() } ?: Esp32LiveFrameSink.DEFAULT_FEED_ID
        if (normalized == boundFeedId) return
        if (isWindowAttached) {
            Esp32LiveFrameSink.detachView(boundFeedId, this)
        }
        boundFeedId = normalized
        frameCanvas.logTagFeedId = normalized
        frameCanvas.frameBitmap = null
        frameCanvas.postInvalidate()
        if (isWindowAttached) {
            Esp32LiveFrameSink.attachView(boundFeedId, this)
        }
    }

    fun presentBitmap(bmp: Bitmap?) {
        frameCanvas.frameBitmap = bmp
        frameCanvas.postInvalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        isWindowAttached = true
        Esp32LiveFrameSink.attachView(boundFeedId, this)
    }

    override fun onDetachedFromWindow() {
        isWindowAttached = false
        Esp32LiveFrameSink.detachView(boundFeedId, this)
        super.onDetachedFromWindow()
    }
}
