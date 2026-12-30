package dev.plexus.plexus_remote

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.zip.GZIPInputStream

/**
 * Installs a newer version of this app that came from the user's computer.
 * Android accepts it only with the signature of the app that is already here.
 */
object Updates {
    private const val PREFS = "plexus"
    private const val ANNOUNCE = "announceUpdate"
    private const val ASKS = "asksToInstall"
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var waiting: MethodChannel.Result? = null
    private var quiet = false
    private var wanted = ""

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun status(context: Context): Map<String, Any?> {
        val own = context.packageManager.getPackageInfo(context.packageName, 0)
        return mapOf(
            "version" to own.versionName,
            "code" to own.longVersionCode,
            // The user lets this app install apps, which includes its own updates.
            "allowed" to context.packageManager.canRequestPackageInstalls(),
            "metered" to context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered,
            "folder" to File(context.noBackupFilesDir, "update").apply { mkdirs() }.path,
            // The download that this phone does not install without a question.
            "asks" to prefs(context).getString(ASKS, null),
        )
    }

    /**
     * Answers only if the app is still running afterwards, that is, if it was
     * not replaced. `quietly` never shows anything; it gives up instead.
     */
    fun install(context: Context, path: String, sha256: String, quietly: Boolean, result: MethodChannel.Result) {
        if (waiting != null) return result.success("busy")
        if (quietly && Build.VERSION.SDK_INT < 31) return result.success("asks")
        waiting = result
        quiet = quietly
        wanted = sha256
        // Android does not open the app again by itself, so a notification offers it.
        prefs(context).edit().putBoolean(ANNOUNCE, !quietly).commit()
        worker.execute {
            val outcome = try {
                if (digest(File(path)) != sha256) "damaged" else {
                    hand(context, File(path))
                    null
                }
            } catch (error: Exception) {
                if (error.message?.contains("ENOSPC") == true) "storage" else "failed"
            }
            if (outcome != null) main.post { answer(context, outcome) }
        }
    }

    private fun digest(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun hand(context: Context, file: File) {
        val installer = context.packageManager.packageInstaller
        for (old in installer.mySessions) installer.abandonSession(old.sessionId)
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName) // Nothing but this app itself.
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("plexus", 0, -1).use { output ->
                GZIPInputStream(file.inputStream().buffered(65536), 65536).use { it.copyTo(output, 65536) }
                session.fsync(output)
            }
            // The system adds the outcome to this intent, so it cannot be immutable.
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            session.commit(PendingIntent.getBroadcast(context, 3, Intent(context, OutcomeReceiver::class.java), flags).intentSender)
        }
    }

    private fun answer(context: Context, outcome: String) {
        prefs(context).edit().putBoolean(ANNOUNCE, false).apply()
        waiting?.success(outcome)
        waiting = null
    }

    /** The app was replaced by a newer one after the user asked for it. */
    fun replaced(context: Context) {
        File(context.noBackupFilesDir, "update").deleteRecursively()
        val asked = prefs(context).getBoolean(ANNOUNCE, false)
        prefs(context).edit().remove(ANNOUNCE).remove(ASKS).apply()
        if (asked) Notices.updated(context, context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "")
    }

    class OutcomeReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION")
                    val question = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    val screen = PhoneBridge.activity
                    if (!quiet && screen != null && question != null) return screen.startActivity(question)
                    context.packageManager.packageInstaller.let { for (old in it.mySessions) it.abandonSession(old.sessionId) }
                    prefs(context).edit().putString(ASKS, wanted).apply()
                    answer(context, "asks")
                }
                PackageInstaller.STATUS_SUCCESS -> answer(context, "installed")
                PackageInstaller.STATUS_FAILURE_ABORTED -> answer(context, "cancelled")
                PackageInstaller.STATUS_FAILURE_STORAGE -> answer(context, "storage")
                PackageInstaller.STATUS_FAILURE_CONFLICT -> answer(context, "conflict")
                else -> answer(context, "failed")
            }
        }
    }
}
