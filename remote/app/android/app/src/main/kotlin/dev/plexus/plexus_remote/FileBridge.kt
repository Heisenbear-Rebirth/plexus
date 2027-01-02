package dev.plexus.plexus_remote

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.Executors

/**
 * The files of this phone, without any permission: it reads what the user picks
 * in the system's own dialog, and keeps what it fetches in the downloads.
 */
object FileBridge {
    const val PICK = 42
    private var channel: MethodChannel? = null
    private var waiting: MethodChannel.Result? = null
    private val work = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val reading = HashMap<String, InputStream>()
    private val writing = HashMap<String, OutputStream>()

    fun attach(context: Context, engine: FlutterEngine) {
        channel = MethodChannel(engine.dartExecutor.binaryMessenger, "dev.plexus/files").apply {
            setMethodCallHandler { call, result -> handle(context.applicationContext, call, result) }
        }
    }

    fun detach() {
        channel?.setMethodCallHandler(null)
        channel = null
        work.execute {
            (reading.values + writing.values).forEach { runCatching { it.close() } }
            reading.clear()
            writing.clear()
        }
    }

    /** What touches a file happens next to the screen's thread, one after the other. */
    private fun aside(result: MethodChannel.Result, run: () -> Any?) = work.execute {
        try {
            val answer = run()
            main.post { result.success(answer) }
        } catch (e: Exception) {
            val full = generateSequence<Throwable>(e) { it.cause }.any { it.message?.contains("ENOSPC") == true }
            main.post { result.error("file", if (full) "手机的存储空间不足。" else "手机上不能读写这个文件。", null) }
        }
    }

    private fun handle(context: Context, call: MethodCall, result: MethodChannel.Result) {
        val files = context.contentResolver
        when (call.method) {
            "pick" -> pick(result)
            "read" -> aside(result) {
                val uri = call.argument<String>("uri")!!
                val from = reading.getOrPut(uri) { files.openInputStream(Uri.parse(uri))!! }
                val data = ByteArray(call.argument<Int>("length")!!)
                var size = 0
                while (size < data.size) {
                    val n = from.read(data, size, data.size - size)
                    if (n < 0) break
                    size += n
                }
                if (size == data.size) data else data.copyOf(size)
            }
            // From the beginning again: not every source can go back.
            "seek" -> aside(result) {
                val uri = call.argument<String>("uri")!!
                reading.remove(uri)?.close()
                var left = call.argument<Number>("offset")!!.toLong()
                if (left > 0) {
                    val from = files.openInputStream(Uri.parse(uri))!!
                    while (left > 0) {
                        val n = from.skip(left)
                        if (n > 0) left -= n else if (from.read() < 0) break else left--
                    }
                    reading[uri] = from
                }
                null
            }
            "close" -> aside(result) {
                reading.remove(call.argument<String>("uri")!!)?.close()
                null
            }
            "create" -> aside(result) { create(context, call.argument<String>("name")!!, call.argument<String>("folder").orEmpty()) }
            "write" -> aside(result) {
                writing[call.argument<String>("handle")!!]!!.write(call.argument<ByteArray>("data")!!)
                null
            }
            "finish" -> aside(result) {
                val handle = call.argument<String>("handle")!!
                writing.remove(handle)!!.close()
                files.update(Uri.parse(handle), ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
                handle
            }
            "discard" -> aside(result) {
                val handle = call.argument<String>("handle")!!
                runCatching { writing.remove(handle)?.close() }
                files.delete(Uri.parse(handle), null, null)
                null
            }
            "show" -> {
                show(context, Uri.parse(call.arguments as String), result)
            }
            "accept" -> result.success(null)
            else -> result.notImplemented()
        }
    }

    /** Until it is whole, only this app sees it; the system clears it away if it never is. */
    private fun create(context: Context, name: String, folder: String): String {
        if (Build.VERSION.SDK_INT < 29) throw IllegalStateException("needs Android 10")
        val place = Environment.DIRECTORY_DOWNLOADS + if (folder.isEmpty()) "" else "/$folder"
        val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            put(MediaStore.MediaColumns.RELATIVE_PATH, place)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        })!!
        writing[uri.toString()] = context.contentResolver.openOutputStream(uri)!!
        return uri.toString()
    }

    private fun pick(result: MethodChannel.Result) {
        val screen = PhoneBridge.activity
        if (screen == null || waiting != null) return result.success(emptyList<Any>())
        waiting = result
        try {
            screen.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK)
        } catch (_: ActivityNotFoundException) {
            waiting = null
            result.error("file", "这台手机没有选择文件的页面。", null)
        }
    }

    fun picked(context: Context, code: Int, data: Intent?) {
        val result = waiting ?: return
        waiting = null
        val many = data?.clipData
        val uris = if (code != Activity.RESULT_OK || data == null) emptyList() else if (many != null) List(many.itemCount) { many.getItemAt(it).uri } else listOfNotNull(data.data)
        aside(result) { uris.map { describe(context, it) } }
    }

    private fun describe(context: Context, uri: Uri): Map<String, Any?> {
        var name = uri.lastPathSegment ?: "文件"
        var size = -1L
        var at: Long? = null
        context.contentResolver.query(uri, null, null, null, null)?.use { row ->
            if (!row.moveToFirst()) return@use
            fun of(column: String) = row.getColumnIndex(column).takeIf { it >= 0 && !row.isNull(it) }
            of(OpenableColumns.DISPLAY_NAME)?.let { name = row.getString(it) }
            of(OpenableColumns.SIZE)?.let { size = row.getLong(it) }
            of(DocumentsContract.Document.COLUMN_LAST_MODIFIED)?.let { at = row.getLong(it) }
        }
        // Some sources do not know it beforehand.
        if (size < 0) size = context.contentResolver.openInputStream(uri)!!.use { from ->
            val part = ByteArray(1 shl 16)
            generateSequence { from.read(part) }.takeWhile { it >= 0 }.sumOf { it.toLong() }
        }
        return mapOf("uri" to uri.toString(), "name" to name, "size" to size, "at" to at)
    }

    private fun show(context: Context, uri: Uri, result: MethodChannel.Result) {
        val open = Intent(Intent.ACTION_VIEW).setDataAndType(uri, context.contentResolver.getType(uri)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            val screen = PhoneBridge.activity
            if (screen != null) screen.startActivity(open) else context.startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            result.success(null)
        } catch (_: ActivityNotFoundException) {
            result.error("file", "没有能打开这种文件的应用。", null)
        }
    }
}
