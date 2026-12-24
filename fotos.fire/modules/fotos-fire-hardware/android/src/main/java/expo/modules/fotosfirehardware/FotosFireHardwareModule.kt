package expo.modules.fotosfirehardware

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import android.media.MediaRecorder
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.StatFs
import android.os.storage.StorageManager
import android.os.storage.StorageVolume
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Native Fire TV / Android TV hardware bridge:
 *
 * 1. USB storage volume enumeration, live mount/unmount events, directory I/O,
 *    and bounded JPEG thumbnail generation for `one/` gallery folders.
 * 2. Push-to-talk voice capture over `AudioRecord` (Fire TV Voice Remote
 *    `BTLE-In` or USB microphone) with utterance watchdog framing so live 16 kHz
 *    PCM16 chunks stream immediately to a paired ONE peer, plus `AudioTrack`
 *    playback for streamed voice replies.
 */
class FotosFireHardwareModule : Module() {
    private val voiceLock = Any()
    private val captureRunning = AtomicBoolean(false)
    private var captureThread: Thread? = null
    private var watchdogExecutor: ScheduledExecutorService? = null
    private var activeAudioRecord: AudioRecord? = null
    private var activeSessionId: String? = null

    private val playbackExecutor = Executors.newSingleThreadExecutor()
    private val playbackLock = Any()
    private var activeAudioTrack: AudioTrack? = null
    private var activePlaybackSampleRate = 0

    private var storageReceiver: BroadcastReceiver? = null

    // Direct LAN QuicVC ME32 camera receivers (Path B, multi-feed keyed by feedId)
    private val camSessions = ConcurrentHashMap<String, Esp32CamSession>()

    override fun definition() = ModuleDefinition {
        Name("FotosFireHardware")
        Events(
            "onStorageChanged",
            "onVoiceState",
            "onVoiceChunk",
            "onVoiceUtteranceEnd",
            "onEsp32CameraCapabilities",
            "onEsp32CameraFrame",
            "onEsp32CameraState",
            "onEsp32CameraStats"
        )

        OnCreate {
            registerStorageReceiver()
        }

        OnDestroy {
            unregisterStorageReceiver()
            stopVoiceCaptureInternal("destroyed")
            stopPlaybackInternal()
            stopEsp32CameraInternal("destroyed")
            playbackExecutor.shutdownNow()
        }

        // ---- USB / External Storage ----

        AsyncFunction("listStorageVolumes") {
            enumerateStorageVolumes()
        }

        AsyncFunction("listDirectory") { dirPath: String ->
            val dir = File(dirPath)
            if (!dir.exists() || !dir.isDirectory) {
                return@AsyncFunction emptyList<Map<String, Any>>()
            }
            val children = dir.listFiles() ?: return@AsyncFunction emptyList<Map<String, Any>>()
            children.map { child ->
                mapOf(
                    "name" to child.name,
                    "path" to child.absolutePath,
                    "isDirectory" to child.isDirectory,
                    "size" to (if (child.isFile) child.length().toDouble() else 0.0),
                    "mtime" to child.lastModified().toDouble()
                )
            }
        }

        AsyncFunction("readTextFile") { filePath: String ->
            val file = File(filePath)
            if (!file.exists() || !file.isFile || !file.canRead()) {
                return@AsyncFunction null
            }
            file.readText(Charsets.UTF_8)
        }

        AsyncFunction("writeTextFile") { filePath: String, content: String ->
            val file = File(filePath)
            file.parentFile?.mkdirs()
            file.writeText(content, Charsets.UTF_8)
            true
        }

        AsyncFunction("generateThumbnail") { sourcePath: String, targetPath: String, maxEdge: Int ->
            val boundedEdge = max(64, min(maxEdge, 1024))
            generateBoundedThumbnail(sourcePath, targetPath, boundedEdge)
        }

        // ---- Voice Permissions & Audio Devices ----

        AsyncFunction("hasRecordAudioPermission") {
            hasRecordAudioPermission()
        }

        AsyncFunction("requestRecordAudioPermission") { promise: Promise ->
            val manager = appContext.permissions
            if (manager == null) {
                promise.resolve(hasRecordAudioPermission())
                return@AsyncFunction
            }
            Permissions.askForPermissionsWithPermissionsManager(
                manager,
                promise,
                Manifest.permission.RECORD_AUDIO
            )
        }

        AsyncFunction("openAppPermissionsSettings") {
            openSettingsIntent(
                listOf(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.parse("package:${reactContext()?.packageName ?: "one.fotos.fire"}")
                    },
                    Intent("com.amazon.device.settings.action.APPLICATION_PERMISSION_SETTINGS")
                )
            )
        }

        AsyncFunction("openAllFilesAccessSettings") {
            val pkgUri = Uri.parse("package:${reactContext()?.packageName ?: "one.fotos.fire"}")
            openSettingsIntent(
                listOf(
                    Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                        data = pkgUri
                    },
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = pkgUri
                    }
                )
            )
        }

        AsyncFunction("listAudioInputDevices") {
            enumerateAudioInputDevices()
        }

        // ---- Push-to-Talk Voice Capture & Playback ----

        AsyncFunction("startVoiceCapture") { sampleRate: Int?, chunkMs: Int? ->
            startVoiceCaptureInternal(sampleRate ?: 16000, chunkMs ?: 100)
        }

        AsyncFunction("stopVoiceCapture") {
            stopVoiceCaptureInternal("stopped")
            true
        }

        AsyncFunction("playPcmBase64") { pcmBase64: String, sampleRate: Int? ->
            val bytes = try {
                Base64.decode(pcmBase64, Base64.DEFAULT)
            } catch (_: IllegalArgumentException) {
                return@AsyncFunction false
            }
            if (bytes.isEmpty()) return@AsyncFunction false
            val rate = sampleRate ?: 16000
            playbackExecutor.execute {
                writePlaybackPcm(bytes, rate)
            }
            true
        }

        AsyncFunction("stopPlayback") {
            stopPlaybackInternal()
            true
        }

        // ---- Direct LAN QuicVC ME32 ESP32 Camera (Path B, multi-feed) ----

        AsyncFunction("discoverEsp32Cameras") { timeoutMs: Int? ->
            discoverEsp32CamerasInternal(timeoutMs ?: 2200)
        }

        AsyncFunction("startEsp32CameraStream") { address: String, port: Int, localDeviceId: String, localPubkeyHex: String ->
            startEsp32CameraInternal(Esp32LiveFrameSink.DEFAULT_FEED_ID, address, port, localDeviceId, localPubkeyHex)
        }

        AsyncFunction("startEsp32CameraFeed") { feedId: String, address: String, port: Int, localDeviceId: String, localPubkeyHex: String ->
            startEsp32CameraInternal(feedId, address, port, localDeviceId, localPubkeyHex)
        }

        AsyncFunction("configureEsp32Camera") { configJson: String ->
            sendEsp32CameraConfigInternal(Esp32LiveFrameSink.DEFAULT_FEED_ID, configJson)
        }

        AsyncFunction("configureEsp32CameraFeed") { feedId: String, configJson: String ->
            sendEsp32CameraConfigInternal(feedId, configJson)
        }

        AsyncFunction("stopEsp32CameraStream") {
            stopEsp32CameraInternal("stopped", null)
            true
        }

        AsyncFunction("stopEsp32CameraFeed") { feedId: String ->
            stopEsp32CameraInternal("stopped", feedId)
            true
        }

        View(Esp32CameraSurfaceView::class) {
            Prop("feedId") { view: Esp32CameraSurfaceView, feedId: String? ->
                view.setFeedId(feedId)
            }
        }
    }

    private fun reactContext(): Context? = appContext.reactContext

    private fun openSettingsIntent(candidates: List<Intent>): Boolean {
        val ctx = reactContext() ?: return false
        val activity = appContext.currentActivity
        for (intent in candidates) {
            try {
                if (activity != null) {
                    activity.startActivity(intent)
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    ctx.startActivity(intent)
                }
                return true
            } catch (_: Throwable) {
                // Try next fallback intent.
            }
        }
        return false
    }

    private fun hasRecordAudioPermission(): Boolean {
        val ctx = reactContext() ?: return false
        return ContextCompat.checkSelfPermission(
            ctx,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun registerStorageReceiver() {
        val ctx = reactContext() ?: return
        if (storageReceiver != null) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                val action = intent?.action ?: return
                val payload = Bundle().apply {
                    putString("action", action)
                    putString("uri", intent.dataString ?: "")
                }
                sendEvent("onStorageChanged", payload)
            }
        }
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_MEDIA_MOUNTED)
            addAction(Intent.ACTION_MEDIA_UNMOUNTED)
            addAction(Intent.ACTION_MEDIA_EJECT)
            addAction(Intent.ACTION_MEDIA_REMOVED)
            addAction(Intent.ACTION_MEDIA_BAD_REMOVAL)
            addDataScheme("file")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ctx.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            ctx.registerReceiver(receiver, filter)
        }
        storageReceiver = receiver
    }

    private fun unregisterStorageReceiver() {
        val ctx = reactContext() ?: return
        val receiver = storageReceiver ?: return
        storageReceiver = null
        try {
            ctx.unregisterReceiver(receiver)
        } catch (_: IllegalArgumentException) {
            // Already unregistered.
        }
    }

    private fun resolveVolumeDirectory(volume: StorageVolume): File? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return volume.directory
        }
        return try {
            val method = StorageVolume::class.java.getDeclaredMethod("getPathFile")
            method.invoke(volume) as? File
        } catch (_: Throwable) {
            null
        }
    }

    private fun enumerateStorageVolumes(): List<Map<String, Any?>> {
        val ctx = reactContext() ?: return emptyList()
        val sm = ctx.getSystemService(Context.STORAGE_SERVICE) as? StorageManager ?: return emptyList()
        val appExternalDirs = ctx.getExternalFilesDirs(null).filterNotNull()
        val result = mutableListOf<Map<String, Any?>>()

        for (volume in sm.storageVolumes) {
            if (volume.state != android.os.Environment.MEDIA_MOUNTED &&
                volume.state != android.os.Environment.MEDIA_MOUNTED_READ_ONLY
            ) {
                continue
            }
            if (volume.isPrimary) {
                // Only surface removable / secondary storage here; internal flash is owned by ONE.
                continue
            }
            val rootDir = resolveVolumeDirectory(volume)
            val rootPath = rootDir?.absolutePath
            val uuid = volume.uuid
            val matchingAppDir = appExternalDirs.firstOrNull { dir ->
                (rootPath != null && dir.absolutePath.startsWith(rootPath)) ||
                    (uuid != null && dir.absolutePath.contains("/$uuid/"))
            }
            val probeDir = matchingAppDir ?: rootDir
            val stat = probeDir?.let {
                try {
                    StatFs(it.absolutePath)
                } catch (_: Throwable) {
                    null
                }
            }
            val rootReadable = rootDir != null && rootDir.canRead() && rootDir.listFiles() != null
            val rootWritable = rootDir != null && rootDir.canWrite() &&
                volume.state == android.os.Environment.MEDIA_MOUNTED
            val appFilesWritable = matchingAppDir != null &&
                (matchingAppDir.exists() || matchingAppDir.mkdirs()) &&
                matchingAppDir.canWrite()

            val id = uuid ?: rootPath ?: matchingAppDir?.absolutePath ?: continue
            val label = try {
                volume.getDescription(ctx).takeIf { it.isNotBlank() } ?: "USB Storage"
            } catch (_: Throwable) {
                "USB Storage"
            }
            result.add(
                mapOf(
                    "id" to id,
                    "label" to label,
                    "uuid" to uuid,
                    "rootPath" to rootPath,
                    "rootReadable" to rootReadable,
                    "rootWritable" to rootWritable,
                    "appFilesPath" to matchingAppDir?.absolutePath,
                    "appFilesWritable" to appFilesWritable,
                    "removable" to volume.isRemovable,
                    "totalBytes" to (stat?.totalBytes?.toDouble() ?: 0.0),
                    "freeBytes" to (stat?.availableBytes?.toDouble() ?: 0.0)
                )
            )
        }
        return result
    }

    private fun generateBoundedThumbnail(sourcePath: String, targetPath: String, maxEdge: Int): Map<String, Any?> {
        val source = File(sourcePath)
        if (!source.exists() || !source.isFile || !source.canRead()) {
            return mapOf("ok" to false, "error" to "Source file unavailable")
        }
        val lower = source.name.lowercase()
        val isVideo = lower.endsWith(".mp4") || lower.endsWith(".mov") ||
            lower.endsWith(".m4v") || lower.endsWith(".webm") || lower.endsWith(".mkv")

        val decoded: Bitmap? = if (isVideo) {
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(source.absolutePath)
                retriever.getFrameAtTime(1_000_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    ?: retriever.frameAtTime
            } catch (_: Throwable) {
                null
            } finally {
                try {
                    retriever.release()
                } catch (_: Throwable) {
                    // ignore
                }
            }
        } else {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(source.absolutePath, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                null
            } else {
                var sampleSize = 1
                var w = bounds.outWidth
                var h = bounds.outHeight
                while (w / 2 >= maxEdge || h / 2 >= maxEdge) {
                    sampleSize *= 2
                    w /= 2
                    h /= 2
                }
                val opts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                val raw = BitmapFactory.decodeFile(source.absolutePath, opts)
                raw?.let { applyExifOrientation(it, source.absolutePath) }
            }
        }

        if (decoded == null) {
            return mapOf("ok" to false, "error" to "Could not decode media")
        }

        val scaled = scaleDown(decoded, maxEdge)
        if (scaled !== decoded) {
            decoded.recycle()
        }
        return try {
            val target = File(targetPath)
            target.parentFile?.mkdirs()
            val tmp = File(target.parentFile, ".${target.name}.tmp")
            FileOutputStream(tmp).use { out ->
                scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
            }
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
            mapOf(
                "ok" to true,
                "width" to scaled.width,
                "height" to scaled.height,
                "bytes" to target.length().toDouble()
            )
        } catch (t: Throwable) {
            mapOf("ok" to false, "error" to (t.message ?: t.toString()))
        } finally {
            scaled.recycle()
        }
    }

    private fun applyExifOrientation(bitmap: Bitmap, path: String): Bitmap {
        val orientation = try {
            ExifInterface(path).getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL
            )
        } catch (_: Throwable) {
            ExifInterface.ORIENTATION_NORMAL
        }
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.preScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.preScale(1f, -1f)
            else -> return bitmap
        }
        val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
        if (rotated !== bitmap) bitmap.recycle()
        return rotated
    }

    private fun scaleDown(bitmap: Bitmap, maxEdge: Int): Bitmap {
        val longest = max(bitmap.width, bitmap.height)
        if (longest <= maxEdge) return bitmap
        val ratio = maxEdge.toFloat() / longest.toFloat()
        val width = max(1, (bitmap.width * ratio).roundToInt())
        val height = max(1, (bitmap.height * ratio).roundToInt())
        return Bitmap.createScaledBitmap(bitmap, width, height, true)
    }

    private fun enumerateAudioInputDevices(): List<Map<String, Any?>> {
        val ctx = reactContext() ?: return emptyList()
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return emptyList()
        return am.getDevices(AudioManager.GET_DEVICES_INPUTS).map { d ->
            mapOf(
                "id" to d.id,
                "type" to d.type,
                "name" to (d.productName?.toString() ?: "Audio Input"),
                "address" to (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) d.address else ""),
                "isUsb" to (d.type == AudioDeviceInfo.TYPE_USB_DEVICE || d.type == AudioDeviceInfo.TYPE_USB_HEADSET)
            )
        }
    }

    private fun findUsbMicDevice(): AudioDeviceInfo? {
        val ctx = reactContext() ?: return null
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return null
        return am.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull { d ->
            d.type == AudioDeviceInfo.TYPE_USB_DEVICE || d.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
    }

    private fun startVoiceCaptureInternal(sampleRate: Int, chunkMs: Int): Map<String, Any?> {
        if (!hasRecordAudioPermission()) {
            return mapOf("ok" to false, "error" to "RECORD_AUDIO permission not granted")
        }
        stopVoiceCaptureInternal("restarted")

        val rate = if (sampleRate > 0) sampleRate else 16000
        val chunkDurationMs = max(40, min(chunkMs, 250))
        val samplesPerChunk = (rate * chunkDurationMs) / 1000
        val minBuf = AudioRecord.getMinBufferSize(
            rate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) {
            return mapOf("ok" to false, "error" to "Unsupported audio capture parameters")
        }
        val bufferBytes = max(minBuf * 4, samplesPerChunk * 2 * 4)
        val usbMic = findUsbMicDevice()
        val sourceMode = if (usbMic != null) "usb" else "fire-remote"

        val ar = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                rate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferBytes
            )
        } catch (t: Throwable) {
            return mapOf("ok" to false, "error" to (t.message ?: "Failed to create AudioRecord"))
        }

        if (ar.state != AudioRecord.STATE_INITIALIZED) {
            ar.release()
            return mapOf("ok" to false, "error" to "AudioRecord failed to initialize")
        }
        if (usbMic != null) {
            ar.setPreferredDevice(usbMic)
        }

        val sessionId = UUID.randomUUID().toString()
        val utteranceLock = Any()
        var currentUtteranceId: String? = null
        var utteranceSeq = 0
        var utteranceStartMs = 0L
        val lastActiveAudioMs = AtomicLong(0L)

        fun finishUtteranceLocked(reason: String) {
            val uid = currentUtteranceId ?: return
            val chunks = utteranceSeq
            val durationMs = max(0L, System.currentTimeMillis() - utteranceStartMs)
            currentUtteranceId = null
            utteranceSeq = 0
            utteranceStartMs = 0L
            sendEvent(
                "onVoiceUtteranceEnd",
                Bundle().apply {
                    putString("sessionId", sessionId)
                    putString("utteranceId", uid)
                    putInt("totalChunks", chunks)
                    putDouble("durationMs", durationMs.toDouble())
                    putString("reason", reason)
                }
            )
            sendEvent(
                "onVoiceState",
                Bundle().apply {
                    putString("sessionId", sessionId)
                    putString("state", "armed")
                    putString("source", sourceMode)
                }
            )
        }

        try {
            ar.startRecording()
        } catch (t: Throwable) {
            ar.release()
            return mapOf("ok" to false, "error" to (t.message ?: "Failed to start recording"))
        }

        synchronized(voiceLock) {
            activeAudioRecord = ar
            activeSessionId = sessionId
            captureRunning.set(true)
        }

        sendEvent(
            "onVoiceState",
            Bundle().apply {
                putString("sessionId", sessionId)
                putString("state", "armed")
                putString("source", sourceMode)
            }
        )

        // Fire TV's BTLE remote blocks AudioRecord.read() once the mic button is
        // released, so a lightweight watchdog detects release / silence cleanly.
        val watchdog = Executors.newSingleThreadScheduledExecutor()
        watchdog.scheduleAtFixedRate({
            if (!captureRunning.get()) return@scheduleAtFixedRate
            val lastMs = lastActiveAudioMs.get()
            if (lastMs == 0L) return@scheduleAtFixedRate
            val idleMs = System.currentTimeMillis() - lastMs
            if (idleMs >= 750L) {
                synchronized(utteranceLock) {
                    if (currentUtteranceId != null && (System.currentTimeMillis() - lastActiveAudioMs.get()) >= 750L) {
                        finishUtteranceLocked(if (sourceMode == "fire-remote") "release" else "silence")
                    }
                }
            }
        }, 200L, 150L, TimeUnit.MILLISECONDS)

        val worker = Thread({
            val samples = ShortArray(samplesPerChunk)
            val rawBytes = ByteArray(samplesPerChunk * 2)
            try {
                while (captureRunning.get()) {
                    val count = ar.read(samples, 0, samples.size)
                    if (count <= 0) {
                        if (!captureRunning.get()) break
                        try {
                            Thread.sleep(50)
                        } catch (_: InterruptedException) {
                            break
                        }
                        continue
                    }

                    var peak = 0
                    var nonZero = 0
                    var sumSq = 0.0
                    val bb = ByteBuffer.wrap(rawBytes).order(ByteOrder.LITTLE_ENDIAN)
                    for (i in 0 until count) {
                        val s = samples[i]
                        bb.putShort(s)
                        val a = abs(s.toInt())
                        if (a > 0) nonZero++
                        if (a > peak) peak = a
                        sumSq += s.toDouble() * s.toDouble()
                    }
                    val rms = sqrt(sumSq / count.toDouble()).roundToInt()

                    // On Fire TV BTLE-In, idle produces zero samples / blocked reads;
                    // any non-zero frame means the hardware push-to-talk button is held.
                    // On a continuous USB mic, gate lightly above the noise floor.
                    val isSpeechFrame = if (sourceMode == "fire-remote") {
                        nonZero > 0
                    } else {
                        rms >= 65 || peak >= 260
                    }

                    if (!isSpeechFrame) continue

                    val now = System.currentTimeMillis()
                    lastActiveAudioMs.set(now)
                    var uid: String
                    var seq: Int
                    var startedNow = false
                    synchronized(utteranceLock) {
                        if (currentUtteranceId == null) {
                            currentUtteranceId = UUID.randomUUID().toString()
                            utteranceSeq = 0
                            utteranceStartMs = now
                            startedNow = true
                        }
                        uid = currentUtteranceId!!
                        seq = utteranceSeq++
                    }

                    if (startedNow) {
                        sendEvent(
                            "onVoiceState",
                            Bundle().apply {
                                putString("sessionId", sessionId)
                                putString("state", "speaking")
                                putString("source", sourceMode)
                            }
                        )
                    }

                    val encoded = Base64.encodeToString(rawBytes, 0, count * 2, Base64.NO_WRAP)
                    sendEvent(
                        "onVoiceChunk",
                        Bundle().apply {
                            putString("sessionId", sessionId)
                            putString("utteranceId", uid)
                            putInt("seq", seq)
                            putString("pcmBase64", encoded)
                            putInt("sampleRate", rate)
                            putInt("channels", 1)
                            putInt("rms", rms)
                            putInt("peak", peak)
                        }
                    )
                }
            } catch (t: Throwable) {
                if (captureRunning.get()) {
                    sendEvent(
                        "onVoiceState",
                        Bundle().apply {
                            putString("sessionId", sessionId)
                            putString("state", "error")
                            putString("error", t.message ?: t.toString())
                        }
                    )
                }
            } finally {
                synchronized(utteranceLock) {
                    finishUtteranceLocked("stopped")
                }
            }
        }, "FotosFireVoiceCapture")

        synchronized(voiceLock) {
            watchdogExecutor = watchdog
            captureThread = worker
        }
        worker.start()

        return mapOf(
            "ok" to true,
            "sessionId" to sessionId,
            "sampleRate" to rate,
            "source" to sourceMode
        )
    }

    private fun stopVoiceCaptureInternal(reason: String) {
        val ar: AudioRecord?
        val thread: Thread?
        val watchdog: ScheduledExecutorService?
        val sessionId: String?
        synchronized(voiceLock) {
            captureRunning.set(false)
            ar = activeAudioRecord
            thread = captureThread
            watchdog = watchdogExecutor
            sessionId = activeSessionId
            activeAudioRecord = null
            captureThread = null
            watchdogExecutor = null
            activeSessionId = null
        }
        watchdog?.shutdownNow()
        try {
            ar?.stop()
        } catch (_: Throwable) {
            // ignore
        }
        try {
            ar?.release()
        } catch (_: Throwable) {
            // ignore
        }
        thread?.interrupt()
        if (sessionId != null && reason != "destroyed") {
            sendEvent(
                "onVoiceState",
                Bundle().apply {
                    putString("sessionId", sessionId)
                    putString("state", "stopped")
                    putString("reason", reason)
                }
            )
        }
    }

    private fun writePlaybackPcm(bytes: ByteArray, sampleRate: Int) {
        synchronized(playbackLock) {
            if (activeAudioTrack == null || activePlaybackSampleRate != sampleRate) {
                stopPlaybackLocked()
                val minBuf = AudioTrack.getMinBufferSize(
                    sampleRate,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                )
                if (minBuf <= 0) return
                val track = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(sampleRate)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build()
                    )
                    .setBufferSizeInBytes(max(minBuf * 2, 6400))
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
                track.play()
                activeAudioTrack = track
                activePlaybackSampleRate = sampleRate
            }
            activeAudioTrack?.write(bytes, 0, bytes.size)
        }
    }

    private fun stopPlaybackLocked() {
        val track = activeAudioTrack ?: return
        activeAudioTrack = null
        activePlaybackSampleRate = 0
        try {
            track.pause()
            track.flush()
            track.stop()
        } catch (_: Throwable) {
            // ignore
        }
        try {
            track.release()
        } catch (_: Throwable) {
            // ignore
        }
    }

    private fun stopPlaybackInternal() {
        synchronized(playbackLock) {
            stopPlaybackLocked()
        }
    }

    // ---- Direct LAN QuicVC ME32 ESP32 Camera Implementation (Multi-Feed) ----

    private data class PendingCamMessage(
        val streamId: Int,
        val chunkCount: Int,
        val chunks: Array<ByteArray?>,
        var received: Int = 0,
        var totalBytes: Int = 0,
        val createdAtMs: Long = System.currentTimeMillis()
    )

    private class Esp32CamSession(
        val feedId: String,
        val peerAddress: InetAddress,
        val peerPort: Int,
        val dcid: ByteArray,
        val scid: ByteArray
    ) {
        val lock = Any()
        val running = AtomicBoolean(true)
        var socket: DatagramSocket? = null
        var rxThread: Thread? = null
        var heartbeatExec: ScheduledExecutorService? = null
        var packetNum: Int = 0
        var msgId: Int = 1
        var deliveredFrames: Int = 0
        var completedFrames: Int = 0
        var incompleteFrames: Int = 0
        var lastStatsEmitMs: Long = System.currentTimeMillis()
        var lastFrameEventMs: Long = 0L

        fun buildQuicVcHeaderLocked(packetType: Int): ByteArray {
            val out = ByteArray(1 + 4 + 1 + dcid.size + 1 + scid.size + 1)
            var off = 0
            out[off++] = (0x80 or (packetType and 0x03)).toByte()
            out[off++] = 0x00; out[off++] = 0x00; out[off++] = 0x00; out[off++] = 0x01
            out[off++] = dcid.size.toByte()
            System.arraycopy(dcid, 0, out, off, dcid.size); off += dcid.size
            out[off++] = scid.size.toByte()
            System.arraycopy(scid, 0, out, off, scid.size); off += scid.size
            out[off] = (packetNum++ and 0xFF).toByte()
            return out
        }
    }

    private fun startEsp32CameraInternal(
        rawFeedId: String,
        address: String,
        port: Int,
        localDeviceId: String,
        localPubkeyHex: String
    ): Boolean {
        val feedId = rawFeedId.takeIf { it.isNotBlank() } ?: Esp32LiveFrameSink.DEFAULT_FEED_ID
        stopEsp32CameraInternal("restarted", feedId)
        val inet = InetAddress.getByName(address)
        val rng = SecureRandom()
        val session = Esp32CamSession(
            feedId = feedId,
            peerAddress = inet,
            peerPort = port,
            dcid = ByteArray(8).also { rng.nextBytes(it) },
            scid = ByteArray(8).also { rng.nextBytes(it) }
        )
        camSessions[feedId] = session

        synchronized(session.lock) {
            val sock = DatagramSocket()
            sock.soTimeout = 1000
            sock.receiveBufferSize = 512 * 1024
            session.socket = sock

            val connectedFlag = AtomicBoolean(false)
            val challengeBytes = ByteArray(16).also { rng.nextBytes(it) }
            val challengeHex = challengeBytes.joinToString("") { "%02x".format(it) }
            val vcInitJson = (
                "{\"challenge\":\"$challengeHex\",\"credential\":{\"credentialSubject\":{" +
                "\"id\":\"$localDeviceId\",\"publicKeyHex\":\"$localPubkeyHex\"}}}"
            ).toByteArray(Charsets.UTF_8)

            fun sendVcInitLocked() {
                val hdr = session.buildQuicVcHeaderLocked(0x00)
                val initPkt = ByteArray(hdr.size + 3 + vcInitJson.size)
                System.arraycopy(hdr, 0, initPkt, 0, hdr.size)
                var off = hdr.size
                initPkt[off++] = 0x10.toByte()
                initPkt[off++] = ((vcInitJson.size shr 8) and 0xFF).toByte()
                initPkt[off++] = (vcInitJson.size and 0xFF).toByte()
                System.arraycopy(vcInitJson, 0, initPkt, off, vcInitJson.size)
                sock.send(DatagramPacket(initPkt, initPkt.size, inet, port))
                Log.i("FotosFireCam", "[$feedId] Sent QuicVC VC_INIT (${initPkt.size}B) to $address:$port")
            }

            val rxThread = Thread({
                val buf = ByteArray(2048)
                val pending = LinkedHashMap<String, PendingCamMessage>()
                var rxCount = 0
                while (session.running.get()) {
                    try {
                        val dp = DatagramPacket(buf, buf.size)
                        sock.receive(dp)
                        rxCount += 1
                        if (rxCount <= 5 || rxCount % 100 == 0) {
                            Log.i("FotosFireCam", "[$feedId] RX datagram #$rxCount (${dp.length}B) from ${dp.address?.hostAddress}:${dp.port} type=0x${"%02x".format(buf[0].toInt() and 0xFF)}")
                        }
                        if ((buf[0].toInt() and 0x80) != 0 && (buf[0].toInt() and 0x03) == 0x01) {
                            connectedFlag.set(true)
                        }
                        handleCamDatagram(session, buf, dp.length, pending)
                    } catch (_: java.net.SocketTimeoutException) {
                        // continue polling while session.running
                    } catch (err: Throwable) {
                        if (session.running.get()) {
                            Log.w("FotosFireCam", "[$feedId] UDP rx error: ${err.message}")
                            sendEvent("onEsp32CameraState", Bundle().apply {
                                putString("feedId", feedId)
                                putString("state", "error")
                                putString("error", err.message ?: "UDP receive error")
                            })
                        }
                        break
                    }
                }
            }, "FotosFireEsp32CamRx-$feedId")
            rxThread.isDaemon = true
            rxThread.start()
            session.rxThread = rxThread

            sendVcInitLocked()
            val hbExec = Executors.newSingleThreadScheduledExecutor()
            var ticks = 0
            hbExec.scheduleAtFixedRate({
                if (!session.running.get()) return@scheduleAtFixedRate
                ticks += 1
                try {
                    synchronized(session.lock) {
                        val s = session.socket ?: return@synchronized
                        if (!connectedFlag.get()) {
                            if (ticks <= 10) {
                                sendVcInitLocked()
                            }
                        } else if (ticks % 5 == 0) {
                            val hbHdr = session.buildQuicVcHeaderLocked(0x02)
                            val hb = ByteArray(hbHdr.size + 3)
                            System.arraycopy(hbHdr, 0, hb, 0, hbHdr.size)
                            hb[hbHdr.size] = 0x20.toByte()
                            s.send(DatagramPacket(hb, hb.size, inet, port))
                        }
                    }
                } catch (_: Throwable) {
                    // best effort retry/heartbeat
                }
            }, 1, 1, TimeUnit.SECONDS)
            session.heartbeatExec = hbExec
        }

        sendEvent("onEsp32CameraState", Bundle().apply {
            putString("feedId", feedId)
            putString("state", "connecting")
            putString("address", address)
            putInt("port", port)
        })
        return true
    }

    private fun handleCamDatagram(
        session: Esp32CamSession,
        pkt: ByteArray,
        len: Int,
        pending: LinkedHashMap<String, PendingCamMessage>
    ) {
        if (len < 8 || (pkt[0].toInt() and 0x80) == 0) return
        val pktType = pkt[0].toInt() and 0x03
        var off = 5
        if (off >= len) return
        val dcidLen = pkt[off++].toInt() and 0xFF
        off += dcidLen
        if (off >= len) return
        val scidLen = pkt[off++].toInt() and 0xFF
        off += scidLen + 1
        if (off > len) return

        if (pktType == 0x01) {
            sendEvent("onEsp32CameraState", Bundle().apply {
                putString("feedId", session.feedId)
                putString("state", "connected")
            })
            return
        }
        if (pktType != 0x02) return

        while (off + 3 <= len) {
            val fType = pkt[off++].toInt() and 0xFF
            val fLen = ((pkt[off].toInt() and 0xFF) shl 8) or (pkt[off + 1].toInt() and 0xFF)
            off += 2
            if (off + fLen > len) return
            if (fType == 0x09 && fLen > 9) {
                val streamId = pkt[off].toInt() and 0xFF
                val msgId = ((pkt[off + 1].toInt() and 0xFF) shl 24) or
                    ((pkt[off + 2].toInt() and 0xFF) shl 16) or
                    ((pkt[off + 3].toInt() and 0xFF) shl 8) or
                    (pkt[off + 4].toInt() and 0xFF)
                val chunkIndex = ((pkt[off + 5].toInt() and 0xFF) shl 8) or (pkt[off + 6].toInt() and 0xFF)
                val chunkCount = ((pkt[off + 7].toInt() and 0xFF) shl 8) or (pkt[off + 8].toInt() and 0xFF)
                val dataLen = fLen - 9
                if (chunkCount > 0 && chunkIndex < chunkCount) {
                    val assembled: ByteArray? = if (chunkCount == 1) {
                        pkt.copyOfRange(off + 9, off + 9 + dataLen)
                    } else {
                        val key = "$streamId:$msgId"
                        val now = System.currentTimeMillis()
                        val it = pending.entries.iterator()
                        while (it.hasNext()) {
                            val ev = it.next().value
                            if (now - ev.createdAtMs > 2500L) {
                                if (ev.streamId == 36) {
                                    session.incompleteFrames += 1
                                    if (session.incompleteFrames <= 6 || session.incompleteFrames % 20 == 0) {
                                        Log.i("FotosFireCam", "[${session.feedId}] Incomplete video frame expired: ${ev.received}/${ev.chunkCount} frags")
                                    }
                                    maybeEmitCamStats(session, now)
                                }
                                it.remove()
                            }
                        }
                        if (!pending.containsKey(key) && pending.size >= 12) {
                            val oldestKey = pending.keys.firstOrNull()
                            val oldestVal = if (oldestKey != null) pending.remove(oldestKey) else null
                            if (oldestVal != null && oldestVal.streamId == 36) {
                                session.incompleteFrames += 1
                                if (session.incompleteFrames <= 6 || session.incompleteFrames % 20 == 0) {
                                    Log.i("FotosFireCam", "[${session.feedId}] Incomplete video frame evicted: ${oldestVal.received}/${oldestVal.chunkCount} frags")
                                }
                                maybeEmitCamStats(session, now)
                            }
                        }
                        val entry = pending.getOrPut(key) {
                            PendingCamMessage(streamId, chunkCount, arrayOfNulls(chunkCount))
                        }
                        if (entry.chunkCount == chunkCount && entry.chunks[chunkIndex] == null) {
                            entry.chunks[chunkIndex] = pkt.copyOfRange(off + 9, off + 9 + dataLen)
                            entry.received += 1
                            entry.totalBytes += dataLen
                        }
                        if (entry.received == entry.chunkCount) {
                            pending.remove(key)
                            if (streamId == 36) {
                                session.completedFrames += 1
                                maybeEmitCamStats(session, now)
                            }
                            val full = ByteArray(entry.totalBytes)
                            var pos = 0
                            for (c in entry.chunks) {
                                if (c != null) {
                                    System.arraycopy(c, 0, full, pos, c.size)
                                    pos += c.size
                                }
                            }
                            full
                        } else {
                            null
                        }
                    }
                    if (assembled != null) {
                        dispatchAssembledMe32(session, streamId, assembled)
                    }
                }
            }
            off += fLen
        }
    }

    private fun maybeEmitCamStats(session: Esp32CamSession, nowMs: Long) {
        if (nowMs - session.lastStatsEmitMs < 1500L) return
        session.lastStatsEmitMs = nowMs
        val total = session.completedFrames + session.incompleteFrames
        if (total <= 0) return
        val lossRatio = session.incompleteFrames.toDouble() / total.toDouble()
        sendEvent("onEsp32CameraStats", Bundle().apply {
            putString("feedId", session.feedId)
            putInt("completedFrames", session.completedFrames)
            putInt("incompleteFrames", session.incompleteFrames)
            putDouble("frameLossRatio", lossRatio)
        })
    }

    private fun dispatchAssembledMe32(session: Esp32CamSession, streamId: Int, me32: ByteArray) {
        if (me32.size < 32) return
        // Verify "ME32" magic (0x4D 0x45 0x33 0x32) and version 1
        if (me32[0] != 0x4D.toByte() || me32[1] != 0x45.toByte() ||
            me32[2] != 0x33.toByte() || me32[3] != 0x32.toByte() ||
            me32[4] != 0x01.toByte()
        ) {
            return
        }
        val frameType = me32[5].toInt() and 0xFF
        val codecId = me32[6].toInt() and 0xFF
        val bb = ByteBuffer.wrap(me32).order(ByteOrder.BIG_ENDIAN)
        val sequence = bb.getInt(12)
        val timestampTicks = bb.getLong(16)
        val payloadLen = bb.getInt(28)
        if (payloadLen < 0 || 32 + payloadLen != me32.size) return

        if (frameType == 5 && streamId == 24) {
            val json = String(me32, 32, payloadLen, Charsets.UTF_8)
            Log.i("FotosFireCam", "[${session.feedId}] CAPABILITIES: $json")
            sendEvent("onEsp32CameraCapabilities", Bundle().apply {
                putString("feedId", session.feedId)
                putString("json", json)
            })
        } else if (frameType == 2 && streamId == 36 && (codecId == 3 || codecId == 4) && payloadLen >= 4) {
            if (me32[32] != 0xFF.toByte() || me32[33] != 0xD8.toByte()) {
                return
            }
            session.deliveredFrames += 1
            Esp32LiveFrameSink.submitJpeg(session.feedId, me32, 32, payloadLen)
            if (session.deliveredFrames <= 3 || session.deliveredFrames % 60 == 0) {
                Log.i("FotosFireCam", "[${session.feedId}] Delivered JPEG frame #${session.deliveredFrames} seq=$sequence (${payloadLen}B) -> GpuView")
            }
            val nowMs = System.currentTimeMillis()
            if (session.deliveredFrames == 1 || nowMs - session.lastFrameEventMs >= 1000L) {
                session.lastFrameEventMs = nowMs
                sendEvent("onEsp32CameraFrame", Bundle().apply {
                    putString("feedId", session.feedId)
                    putString("uri", "native://esp32-surface/${session.feedId}")
                    putInt("sequence", sequence)
                    putDouble("timestampTicks", timestampTicks.toDouble())
                    putInt("bytes", payloadLen)
                })
            }
        }
    }

    private fun sendEsp32CameraConfigInternal(rawFeedId: String, configJson: String): Boolean {
        val feedId = rawFeedId.takeIf { it.isNotBlank() } ?: Esp32LiveFrameSink.DEFAULT_FEED_ID
        val session = camSessions[feedId] ?: return false
        val jsonBytes = configJson.toByteArray(Charsets.UTF_8)
        val me32 = ByteArray(32 + jsonBytes.size)
        val bb = ByteBuffer.wrap(me32).order(ByteOrder.BIG_ENDIAN)
        bb.putInt(0, 0x4D453332) // "ME32"
        me32[4] = 1              // version
        me32[5] = 8              // CAMERA_CONFIG
        me32[6] = 0              // CODEC_NONE
        me32[7] = 0              // flags
        bb.putInt(28, jsonBytes.size)
        System.arraycopy(jsonBytes, 0, me32, 32, jsonBytes.size)

        synchronized(session.lock) {
            val sock = session.socket ?: return false
            val hdr = session.buildQuicVcHeaderLocked(0x02)
            val fragLen = 9 + me32.size
            val pkt = ByteArray(hdr.size + 3 + fragLen)
            System.arraycopy(hdr, 0, pkt, 0, hdr.size)
            var off = hdr.size
            pkt[off++] = 0x09.toByte()
            pkt[off++] = ((fragLen shr 8) and 0xFF).toByte()
            pkt[off++] = (fragLen and 0xFF).toByte()
            pkt[off++] = 24.toByte() // QUICVC_MEDIA_STREAMS.CONTROL
            val msgId = session.msgId++
            pkt[off++] = ((msgId shr 24) and 0xFF).toByte()
            pkt[off++] = ((msgId shr 16) and 0xFF).toByte()
            pkt[off++] = ((msgId shr 8) and 0xFF).toByte()
            pkt[off++] = (msgId and 0xFF).toByte()
            pkt[off++] = 0; pkt[off++] = 0 // chunkIndex = 0
            pkt[off++] = 0; pkt[off++] = 1 // chunkCount = 1
            System.arraycopy(me32, 0, pkt, off, me32.size)
            session.completedFrames = 0
            session.incompleteFrames = 0
            session.lastStatsEmitMs = System.currentTimeMillis()
            Log.i("FotosFireCam", "[$feedId] Sent CAMERA_CONFIG: $configJson")
            sock.send(DatagramPacket(pkt, pkt.size, session.peerAddress, session.peerPort))
            return true
        }
    }

    private fun stopEsp32CameraInternal(reason: String, targetFeedId: String? = null) {
        val keys = if (targetFeedId != null) {
            listOf(targetFeedId.takeIf { it.isNotBlank() } ?: Esp32LiveFrameSink.DEFAULT_FEED_ID)
        } else {
            camSessions.keys.toList()
        }
        for (feedId in keys) {
            val session = camSessions.remove(feedId) ?: continue
            val wasRunning = session.running.getAndSet(false)
            Esp32LiveFrameSink.clear(feedId)
            synchronized(session.lock) {
                try { session.heartbeatExec?.shutdownNow() } catch (_: Throwable) {}
                session.heartbeatExec = null
                try { session.socket?.close() } catch (_: Throwable) {}
                session.socket = null
                session.rxThread = null
            }
            if (wasRunning && reason != "restarted" && reason != "destroyed") {
                sendEvent("onEsp32CameraState", Bundle().apply {
                    putString("feedId", feedId)
                    putString("state", "stopped")
                    putString("reason", reason)
                })
            }
        }
        if (targetFeedId == null) {
            Esp32LiveFrameSink.clear(null)
        }
    }

    @Suppress("DEPRECATION")
    private fun discoverEsp32CamerasInternal(timeoutMs: Int): List<Map<String, Any>> {
        val ctx = reactContext() ?: return emptyList()
        val nsd = ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return emptyList()
        val boundedMs = max(600, min(timeoutMs, 5000)).toLong()
        val found = LinkedHashMap<String, Map<String, Any>>()
        val resolveExecutor = Executors.newSingleThreadExecutor()
        val startedLatch = java.util.concurrent.CountDownLatch(1)

        // Run a lightweight raw UDP mDNS PTR query (224.0.0.251:5353) in parallel with
        // Android NsdManager, because Fire OS's mDNSResponder can miss or delay replies
        // from ESP32 devices on busy 2.4 GHz Wi-Fi.
        val mdnsThread = Thread({
            var mSock: java.net.MulticastSocket? = null
            try {
                val group = InetAddress.getByName("224.0.0.251")
                mSock = java.net.MulticastSocket(null).apply {
                    reuseAddress = true
                    soTimeout = 400
                }
                mSock.bind(java.net.InetSocketAddress(0))
                val query = buildMdnsPtrQuery("_one-refinio._udp.local")
                mSock.send(DatagramPacket(query, query.size, group, 5353))
                val deadline = System.currentTimeMillis() + boundedMs
                val rx = ByteArray(2048)
                var resent = false
                while (System.currentTimeMillis() < deadline) {
                    if (!resent && System.currentTimeMillis() + (boundedMs / 2) > deadline) {
                        resent = true
                        try { mSock.send(DatagramPacket(query, query.size, group, 5353)) } catch (_: Throwable) {}
                    }
                    try {
                        val dp = DatagramPacket(rx, rx.size)
                        mSock.receive(dp)
                        parseMdnsResponseForEsp32(rx, dp.length, dp.address?.hostAddress ?: "", found)
                    } catch (_: java.net.SocketTimeoutException) {
                    }
                }
            } catch (_: Throwable) {
            } finally {
                try { mSock?.close() } catch (_: Throwable) {}
            }
        }, "FotosFireEsp32Mdns")
        mdnsThread.isDaemon = true

        val discoveryListener = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String?, errorCode: Int) {
                startedLatch.countDown()
            }

            override fun onStopDiscoveryFailed(serviceType: String?, errorCode: Int) {}

            override fun onDiscoveryStarted(serviceType: String?) {
                startedLatch.countDown()
            }

            override fun onDiscoveryStopped(serviceType: String?) {}

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                resolveExecutor.execute {
                    val resolveLatch = java.util.concurrent.CountDownLatch(1)
                    try {
                        nsd.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                            override fun onResolveFailed(info: NsdServiceInfo?, errorCode: Int) {
                                resolveLatch.countDown()
                            }

                            override fun onServiceResolved(resolved: NsdServiceInfo) {
                                try {
                                    val host = resolved.host?.hostAddress ?: ""
                                    val port = resolved.port
                                    val attrs = resolved.attributes ?: emptyMap()
                                    val txt = HashMap<String, String>()
                                    for ((k, v) in attrs) {
                                        if (v != null) {
                                            txt[k] = String(v, Charsets.UTF_8)
                                        }
                                    }
                                    val deviceType = txt["deviceType"] ?: ""
                                    val capabilities = txt["capabilities"] ?: ""
                                    val serviceName = resolved.serviceName ?: ""
                                    val isEspCam = deviceType.equals("esp32-cam", ignoreCase = true) ||
                                        capabilities.contains("media.esp32", ignoreCase = true) ||
                                        capabilities.contains("camera", ignoreCase = true) ||
                                        serviceName.startsWith("esp32cam", ignoreCase = true)
                                    if (isEspCam && host.isNotEmpty() && !host.contains(":") && port > 0) {
                                        val deviceId = txt["deviceId"] ?: serviceName
                                        val name = txt["name"] ?: serviceName
                                        synchronized(found) {
                                            found[deviceId] = mapOf(
                                                "deviceId" to deviceId,
                                                "name" to name,
                                                "address" to host,
                                                "port" to port,
                                                "deviceType" to deviceType,
                                                "capabilities" to capabilities
                                            )
                                        }
                                    }
                                } finally {
                                    resolveLatch.countDown()
                                }
                            }
                        })
                        resolveLatch.await(2500, TimeUnit.MILLISECONDS)
                    } catch (_: Throwable) {
                        resolveLatch.countDown()
                    }
                }
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
        }

        val multicastLock = try {
            val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            wm?.createMulticastLock("fotos_fire_esp32_mdns")?.apply {
                setReferenceCounted(true)
                acquire()
            }
        } catch (_: Throwable) {
            null
        }

        try {
            mdnsThread.start()
            nsd.discoverServices("_one-refinio._udp", NsdManager.PROTOCOL_DNS_SD, discoveryListener)
            startedLatch.await(800, TimeUnit.MILLISECONDS)
            Thread.sleep(boundedMs)
        } catch (_: Throwable) {
            // Return whatever cameras were resolved before interruption
        } finally {
            try {
                nsd.stopServiceDiscovery(discoveryListener)
            } catch (_: Throwable) {
            }
            try {
                mdnsThread.join(400)
            } catch (_: Throwable) {
            }
            try {
                if (multicastLock?.isHeld == true) multicastLock.release()
            } catch (_: Throwable) {
            }
            resolveExecutor.shutdownNow()
        }

        synchronized(found) {
            return found.values.toList()
        }
    }

    private fun buildMdnsPtrQuery(name: String): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        // DNS header: ID=0, flags=0, QDCOUNT=1, AN/NS/AR=0
        out.write(byteArrayOf(0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0))
        for (label in name.split('.')) {
            val bytes = label.toByteArray(Charsets.UTF_8)
            out.write(bytes.size and 0xFF)
            out.write(bytes)
        }
        out.write(0)
        // QTYPE=PTR (12), QCLASS=IN with unicast-response bit (0x8001)
        out.write(byteArrayOf(0, 12, 0x80.toByte(), 1))
        return out.toByteArray()
    }

    private fun readDnsName(buf: ByteArray, len: Int, startOff: Int): Pair<String, Int>? {
        val labels = ArrayList<String>()
        var off = startOff
        var endOff = -1
        var jumps = 0
        while (off < len && jumps < 12) {
            val b = buf[off].toInt() and 0xFF
            if (b == 0) {
                if (endOff == -1) endOff = off + 1
                break
            }
            if ((b and 0xC0) == 0xC0) {
                if (off + 1 >= len) return null
                val ptr = ((b and 0x3F) shl 8) or (buf[off + 1].toInt() and 0xFF)
                if (endOff == -1) endOff = off + 2
                off = ptr
                jumps++
            } else {
                off++
                if (off + b > len) return null
                labels.add(String(buf, off, b, Charsets.UTF_8))
                off += b
            }
        }
        if (endOff == -1) return null
        return Pair(labels.joinToString("."), endOff)
    }

    private fun parseMdnsResponseForEsp32(
        buf: ByteArray,
        len: Int,
        senderIp: String,
        found: LinkedHashMap<String, Map<String, Any>>
    ) {
        if (len < 12) return
        val qdCount = ((buf[4].toInt() and 0xFF) shl 8) or (buf[5].toInt() and 0xFF)
        val anCount = ((buf[6].toInt() and 0xFF) shl 8) or (buf[7].toInt() and 0xFF)
        val nsCount = ((buf[8].toInt() and 0xFF) shl 8) or (buf[9].toInt() and 0xFF)
        val arCount = ((buf[10].toInt() and 0xFF) shl 8) or (buf[11].toInt() and 0xFF)
        var off = 12
        for (i in 0 until qdCount) {
            val parsed = readDnsName(buf, len, off) ?: return
            off = parsed.second + 4
            if (off > len) return
        }
        val totalRr = anCount + nsCount + arCount
        val txtByName = HashMap<String, HashMap<String, String>>()
        val srvPortByName = HashMap<String, Pair<String, Int>>()
        val ipByHost = HashMap<String, String>()

        for (i in 0 until totalRr) {
            val parsed = readDnsName(buf, len, off) ?: break
            val rrName = parsed.first.lowercase()
            off = parsed.second
            if (off + 10 > len) break
            val rType = ((buf[off].toInt() and 0xFF) shl 8) or (buf[off + 1].toInt() and 0xFF)
            val rdLen = ((buf[off + 8].toInt() and 0xFF) shl 8) or (buf[off + 9].toInt() and 0xFF)
            off += 10
            if (off + rdLen > len) break
            when (rType) {
                16 -> { // TXT
                    val map = txtByName.getOrPut(rrName) { HashMap() }
                    var p = off
                    val end = off + rdLen
                    while (p < end) {
                        val l = buf[p++].toInt() and 0xFF
                        if (p + l > end) break
                        val entry = String(buf, p, l, Charsets.UTF_8)
                        val eq = entry.indexOf('=')
                        if (eq > 0) map[entry.substring(0, eq)] = entry.substring(eq + 1)
                        p += l
                    }
                }
                33 -> { // SRV
                    if (rdLen >= 6) {
                        val port = ((buf[off + 4].toInt() and 0xFF) shl 8) or (buf[off + 5].toInt() and 0xFF)
                        val target = readDnsName(buf, len, off + 6)?.first?.lowercase() ?: ""
                        srvPortByName[rrName] = Pair(target, port)
                    }
                }
                1 -> { // A
                    if (rdLen == 4) {
                        val ip = "${buf[off].toInt() and 0xFF}.${buf[off + 1].toInt() and 0xFF}.${buf[off + 2].toInt() and 0xFF}.${buf[off + 3].toInt() and 0xFF}"
                        ipByHost[rrName] = ip
                    }
                }
            }
            off += rdLen
        }

        val candidates = HashSet<String>()
        candidates.addAll(txtByName.keys)
        candidates.addAll(srvPortByName.keys)
        for (svcName in candidates) {
            if (!svcName.contains("_one-refinio._udp")) continue
            val txt = txtByName[svcName] ?: emptyMap()
            val deviceType = txt["deviceType"] ?: ""
            val capabilities = txt["capabilities"] ?: ""
            val isEspCam = deviceType.equals("esp32-cam", ignoreCase = true) ||
                capabilities.contains("media.esp32", ignoreCase = true) ||
                capabilities.contains("camera", ignoreCase = true) ||
                svcName.startsWith("esp32cam")
            if (!isEspCam) continue
            val srv = srvPortByName[svcName]
            val port = srv?.second ?: 49497
            val hostIp = (srv?.first?.let { ipByHost[it] }) ?: senderIp
            if (hostIp.isEmpty() || hostIp.contains(":")) continue
            val shortName = svcName.substringBefore("._one-refinio._udp")
            val deviceId = txt["deviceId"] ?: shortName
            val displayName = txt["name"] ?: shortName
            synchronized(found) {
                found[deviceId] = mapOf(
                    "deviceId" to deviceId,
                    "name" to displayName,
                    "address" to hostIp,
                    "port" to port,
                    "deviceType" to deviceType,
                    "capabilities" to capabilities
                )
            }
        }
    }
}
