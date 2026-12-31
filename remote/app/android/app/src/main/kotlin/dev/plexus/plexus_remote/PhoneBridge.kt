package dev.plexus.plexus_remote

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/** What the Dart side asks of the phone, and what it is told by it. */
object PhoneBridge {
    const val ASK_NOTIFICATIONS = 41
    private const val PREFS = "plexus"
    private var channel: MethodChannel? = null
    private var waiting: MethodChannel.Result? = null

    /** The screen, while there is one: the system's dialogs need it. */
    var activity: Activity? = null

    /** The session of a tapped notification, until the app has asked for it. */
    var opened: String? = null

    fun attach(context: Context, engine: FlutterEngine) {
        channel = MethodChannel(engine.dartExecutor.binaryMessenger, "dev.plexus/phone").apply {
            setMethodCallHandler { call, result -> handle(context, call, result) }
        }
    }

    fun detach() {
        channel?.setMethodCallHandler(null)
        channel = null
    }

    /** `done` runs when the Dart side has finished, or right away if there is none. */
    fun tell(method: String, arguments: Any? = null, done: () -> Unit = {}) {
        val target = channel ?: return done()
        target.invokeMethod(method, arguments, object : MethodChannel.Result {
            override fun success(result: Any?) = done()
            override fun error(code: String, message: String?, details: Any?) = done()
            override fun notImplemented() = done()
        })
    }

    fun wanted(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("service", false)

    private fun handle(context: Context, call: MethodCall, result: MethodChannel.Result) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        when (call.method) {
            // The name shown in the computer's list of phones.
            "name" -> result.success(Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL)
            "status" -> result.success(status(context))
            "ask" -> ask(context, result)
            "settings" -> result.success(openSettings(context, call.arguments as String))
            "service" -> {
                val on = call.arguments == true
                prefs.edit().putBoolean("service", on).apply()
                if (on) LinkService.start(context) else LinkService.stop(context)
                result.success(null)
            }
            "live" -> {
                Notices.live(context, call.arguments<Map<String, Any?>>()!!)
                result.success(null)
            }
            "alert" -> {
                call.argument<String>("mark")?.let { prefs.edit().putString("mark", it).apply() }
                Notices.alert(context, call.arguments<Map<String, Any?>>()!!)
                result.success(null)
            }
            "island" -> {
                Island.want(context, call.arguments == true)
                result.success(null)
            }
            "try" -> {
                Notices.tryOut(context)
                result.success(null)
            }
            "cancel" -> {
                Notices.cancel(context, call.arguments as String?)
                result.success(null)
            }
            "mark" -> result.success(prefs.getString("mark", null))
            "keepMark" -> {
                prefs.edit().putString("mark", call.arguments as String?).apply()
                result.success(null)
            }
            "installed" -> result.success(Updates.status(context))
            "install" -> Updates.install(context, call.argument<String>("path")!!, call.argument<String>("sha256")!!, call.argument<Boolean>("quietly") == true, result)
            "opened" -> {
                result.success(opened)
                opened = null
            }
            else -> result.notImplemented()
        }
    }

    private fun status(context: Context): Map<String, Any?> {
        val notices = context.getSystemService(NotificationManager::class.java)
        return mapOf(
            "allowed" to notices.areNotificationsEnabled(),
            "pinned" to if (Build.VERSION.SDK_INT >= 36) notices.canPostPromotedNotifications() else null,
            "obstacle" to Notices.obstacle(context),
            "asksFirst" to Notices.OWN_LOOK,
            "island" to Island.wanted(context),
            "overlay" to Island.permitted(context),
            "opens" to Island.mayOpen(context),
            "unrestricted" to context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName),
        )
    }

    private fun ask(context: Context, result: MethodChannel.Result) {
        val screen = activity
        val allowed = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        if (allowed || screen == null || Build.VERSION.SDK_INT < 33 || waiting != null) return result.success(allowed)
        if (screen.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return result.success(allowed)
        waiting = result
        screen.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), ASK_NOTIFICATIONS)
    }

    fun answered(context: Context) {
        waiting?.success(context.getSystemService(NotificationManager::class.java).areNotificationsEnabled())
        waiting = null
    }

    private fun openSettings(context: Context, page: String): Boolean {
        val app = Uri.fromParts("package", context.packageName, null)
        val wanted = when (page) {
            "pinned" -> Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            "quiet" -> Intent("android.settings.ZEN_MODE_SETTINGS")
            "overlay" -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, app)
            "background" -> Intent("miui.intent.action.APP_PERM_EDITOR").putExtra("extra_pkgname", context.packageName)
            "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, app)
            "install" -> Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, app)
            else -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        }
        // Not every phone has each of these pages; the app's own page is always there.
        for (intent in listOf(wanted, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))) {
            try {
                (activity ?: context).startActivity(if (activity == null) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) else intent)
                return true
            } catch (_: ActivityNotFoundException) {
            } catch (_: SecurityException) {
            }
        }
        return false
    }
}
