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
import android.os.Build
import android.os.Bundle
import android.os.StatFs
import android.os.storage.StorageManager
import android.os.storage.StorageVolume
import android.provider.Settings
import android.util.Base64
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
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

    override fun definition() = ModuleDefinition {
        Name("FotosFireHardware")
        Events(
            "onStorageChanged",
            "onVoiceState",
            "onVoiceChunk",
            "onVoiceUtteranceEnd"
        )

        OnCreate {
            registerStorageReceiver()
        }

        OnDestroy {
            unregisterStorageReceiver()
            stopVoiceCaptureInternal("destroyed")
            stopPlaybackInternal()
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
}
