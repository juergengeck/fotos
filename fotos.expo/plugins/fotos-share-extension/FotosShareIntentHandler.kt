package fotos.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.MimeTypeMap
import androidx.core.content.IntentCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

object FotosShareIntentHandler {
  private const val TAG = "FotosShareIntent"
  private const val INBOX_ROOT = "fotos-share-inbox"
  private const val QUEUE_DIR = "queue"
  private const val FILES_DIR = "files"
  private const val MANIFEST_FILE = "manifest.json"
  private const val STAGING_MARKER = ".staging"
  private const val APP_SCHEME = "fotosone"
  private const val SELECTION_ROUTE = "share-selection"

  private val executor = Executors.newSingleThreadExecutor()

  fun isShareIntent(intent: Intent?): Boolean {
    val action = intent?.action ?: return false
    return action == Intent.ACTION_SEND || action == Intent.ACTION_SEND_MULTIPLE
  }

  fun handleShareIntent(activity: Activity, intent: Intent?): Intent? {
    if (!isShareIntent(intent) || intent == null) {
      return null
    }

    val uris = extractSharedUris(intent)
    if (uris.isEmpty()) {
      return null
    }

    val batchId = UUID.randomUUID().toString().lowercase(Locale.US)
    val appContext = activity.applicationContext
    val batchDir = File(File(File(appContext.filesDir, INBOX_ROOT), QUEUE_DIR), batchId)
    val filesDir = File(batchDir, FILES_DIR)
    if (!filesDir.exists() && !filesDir.mkdirs()) {
      Log.w(TAG, "Failed to create share inbox directory: ${filesDir.absolutePath}")
      return null
    }

    val stagingFile = File(batchDir, STAGING_MARKER)
    try {
      stagingFile.writeText(batchId, Charsets.UTF_8)
    } catch (error: Exception) {
      Log.w(TAG, "Failed to create staging marker", error)
    }

    val fallbackMime = intent.type?.takeIf { it.isNotBlank() && !it.endsWith("/*") }
    val sourceApp = activity.referrer?.host
    val createdAt = isoTimestampNow()

    executor.execute {
      stageBatch(
        context = appContext,
        batchId = batchId,
        batchDir = batchDir,
        filesDir = filesDir,
        stagingFile = stagingFile,
        uris = uris,
        fallbackMime = fallbackMime,
        sourceApp = sourceApp,
        createdAt = createdAt,
      )
    }

    return Intent(
      Intent.ACTION_VIEW,
      Uri.parse("$APP_SCHEME://$SELECTION_ROUTE?batchId=$batchId"),
    )
  }

  private fun extractSharedUris(intent: Intent): List<Uri> {
    val result = LinkedHashSet<Uri>()

    when (intent.action) {
      Intent.ACTION_SEND -> {
        IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let {
          result.add(it)
        }
      }
      Intent.ACTION_SEND_MULTIPLE -> {
        IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
          ?.forEach { uri ->
            if (uri != null) {
              result.add(uri)
            }
          }
      }
    }

    val clipData = intent.clipData
    if (clipData != null) {
      for (index in 0 until clipData.itemCount) {
        clipData.getItemAt(index)?.uri?.let { result.add(it) }
      }
    }

    return result.toList()
  }

  private fun stageBatch(
    context: Context,
    batchId: String,
    batchDir: File,
    filesDir: File,
    stagingFile: File,
    uris: List<Uri>,
    fallbackMime: String?,
    sourceApp: String?,
    createdAt: String,
  ) {
    val resolver = context.contentResolver
    val itemsArray = JSONArray()
    val usedRelativePaths = HashSet<String>()
    val manifestFile = File(batchDir, MANIFEST_FILE)
    var wroteManifest = false

    try {
      for (uri in uris) {
        try {
          val resolvedMime = resolver.getType(uri)
            ?.takeIf { it.isNotBlank() && !it.endsWith("/*") }
            ?: fallbackMime
          val displayName = resolveDisplayName(context, uri)
          val fileExtension = resolveExtension(displayName, resolvedMime)
          val finalMime = resolvedMime
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(fileExtension.lowercase(Locale.US))
          if (!isSupportedMedia(finalMime, fileExtension)) {
            Log.d(TAG, "Skipping non-media shared item $uri (mime=$finalMime, ext=$fileExtension)")
            continue
          }

          val destinationName = uniqueDestinationName(
            preferredName = displayName,
            fileExtension = fileExtension,
            existingRelativePaths = usedRelativePaths,
          )
          val relativePath = "$FILES_DIR/$destinationName"
          val destinationFile = File(filesDir, destinationName)

          val copied = resolver.openInputStream(uri)?.use { input ->
            FileOutputStream(destinationFile).use { output ->
              input.copyTo(output, bufferSize = 64 * 1024)
            }
            true
          } ?: false

          if (!copied) {
            if (destinationFile.exists()) destinationFile.delete()
            Log.w(TAG, "Unable to open input stream for shared URI: $uri")
            continue
          }

          usedRelativePaths.add(relativePath)

          val itemJson = JSONObject().apply {
            put("id", UUID.randomUUID().toString().lowercase(Locale.US))
            put("relativePath", relativePath)
            put("originalName", destinationName)
            if (!finalMime.isNullOrBlank()) {
              put("mimeType", finalMime)
            }
            put("createdAt", createdAt)
            if (!sourceApp.isNullOrBlank()) {
              put("sourceApp", sourceApp)
            }
          }
          itemsArray.put(itemJson)
        } catch (itemError: Exception) {
          Log.w(TAG, "Failed to stage shared item $uri", itemError)
        }
      }

      if (itemsArray.length() == 0) {
        batchDir.deleteRecursively()
        return
      }

      val manifestJson = JSONObject().apply {
        put("batchId", batchId)
        put("createdAt", createdAt)
        if (!sourceApp.isNullOrBlank()) {
          put("sourceApp", sourceApp)
        }
        put("items", itemsArray)
      }

      val manifestTemp = File(batchDir, "$MANIFEST_FILE.tmp")
      manifestTemp.writeText(manifestJson.toString(2), Charsets.UTF_8)
      if (!manifestTemp.renameTo(manifestFile)) {
        manifestFile.writeText(manifestJson.toString(2), Charsets.UTF_8)
        manifestTemp.delete()
      }
      wroteManifest = manifestFile.exists()
    } catch (error: Exception) {
      Log.e(TAG, "Failed to finalize staged share batch $batchId", error)
      if (!wroteManifest) {
        batchDir.deleteRecursively()
      }
    } finally {
      if (stagingFile.exists()) {
        stagingFile.delete()
      }
    }
  }

  private fun isSupportedMedia(mimeType: String?, fileExtension: String): Boolean {
    val normalizedMime = mimeType?.lowercase(Locale.US)
    if (normalizedMime != null && (normalizedMime.startsWith("image/") || normalizedMime.startsWith("video/"))) {
      return true
    }
    return fileExtension.lowercase(Locale.US) in SUPPORTED_MEDIA_EXTENSIONS
  }

  private val SUPPORTED_MEDIA_EXTENSIONS = setOf(
    "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "tif", "tiff", "dng", "bmp",
    "mp4", "mov", "m4v", "webm", "mkv", "3gp", "avi",
  )

  private fun resolveDisplayName(context: Context, uri: Uri): String {
    if (uri.scheme == "content") {
      try {
        context.contentResolver.query(
          uri,
          arrayOf(OpenableColumns.DISPLAY_NAME),
          null,
          null,
          null,
        )?.use { cursor ->
          if (cursor.moveToFirst()) {
            val columnIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (columnIndex >= 0) {
              val value = cursor.getString(columnIndex)
              if (!value.isNullOrBlank()) {
                return value.trim()
              }
            }
          }
        }
      } catch (error: Exception) {
        Log.w(TAG, "Failed to query display name for $uri", error)
      }
    }

    val lastSegment = uri.lastPathSegment?.substringAfterLast('/')?.trim()
    return if (!lastSegment.isNullOrBlank()) lastSegment else "shared-media"
  }

  private fun resolveExtension(displayName: String, mimeType: String?): String {
    val dotIndex = displayName.lastIndexOf('.')
    if (dotIndex > 0 && dotIndex < displayName.length - 1) {
      val ext = displayName.substring(dotIndex + 1).trim().lowercase(Locale.US)
      if (ext.length in 1..10 && ext.all { it.isLetterOrDigit() }) {
        return ext
      }
    }
    if (!mimeType.isNullOrBlank()) {
      val mapped = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType.lowercase(Locale.US))
      if (!mapped.isNullOrBlank()) {
        return mapped.lowercase(Locale.US)
      }
    }
    return "dat"
  }

  private fun uniqueDestinationName(
    preferredName: String,
    fileExtension: String,
    existingRelativePaths: Set<String>,
  ): String {
    val ext = fileExtension.trim().trimStart('.')
    var baseName = preferredName.trim()
    if (ext.isNotEmpty() && baseName.lowercase(Locale.US).endsWith(".${ext.lowercase(Locale.US)}")) {
      baseName = baseName.dropLast(ext.length + 1)
    }
    val sanitizedStem = sanitizeFilenameComponent(baseName.ifEmpty { "shared-media" })
    val suffix = if (ext.isEmpty()) "" else ".$ext"
    var attempt = 0

    while (true) {
      val stem = if (attempt == 0) sanitizedStem else "$sanitizedStem-$attempt"
      val candidate = "$stem$suffix"
      val relativePath = "$FILES_DIR/$candidate"
      if (!existingRelativePaths.contains(relativePath)) {
        return candidate
      }
      attempt += 1
    }
  }

  private fun sanitizeFilenameComponent(value: String): String {
    val cleaned = value
      .replace(Regex("[/:\\\\?%*|\"<>]"), "-")
      .trim()
    return cleaned.ifEmpty { "shared-media" }
  }

  private fun isoTimestampNow(): String {
    val formatter = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
    formatter.timeZone = TimeZone.getTimeZone("UTC")
    return formatter.format(Date())
  }
}
