package dev.plexus.plexus_remote

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock

/**
 * Keeps the connection to the computer while the app is not on screen. It does
 * nothing by itself: the relay's traffic wakes the phone when there is news.
 * Now and then it makes sure that the connection is still there.
 */
class LinkService : Service() {
    companion object {
        private const val CHECK = "check"
        private const val CHECK_MS = 15 * 60_000L
        private const val AWAKE_MS = 30_000L
        var running = false
            private set

        fun start(context: Context) {
            try {
                context.startForegroundService(Intent(context, LinkService::class.java))
            } catch (_: IllegalStateException) {
                // Not allowed from the background right now; opening the app starts it.
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, LinkService::class.java))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var network: Network? = null
    private val networks = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(next: Network) {
            main.post {
                val changed = network != null && network != next
                network = next
                // A connection over the old network is dead, but would not say so for minutes.
                check(if (changed) "moved" else "network")
            }
        }
    }

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        Notices.prepare(this)
        val notice = Notices.liveNotice(this)
        if (Build.VERSION.SDK_INT >= 34) startForeground(Notices.LIVE_ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING) else startForeground(Notices.LIVE_ID, notice)
        running = true
        PlexusEngine.get(this)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networks)
        schedule()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == CHECK) {
            schedule()
            check("check")
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        Notices.ended(this)
        getSystemService(AlarmManager::class.java).cancel(alarm())
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networks)
        if (PhoneBridge.activity == null) PlexusEngine.release()
        super.onDestroy()
    }

    private fun check(reason: String) {
        val awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "plexus:check")
        awake.acquire(AWAKE_MS)
        PhoneBridge.tell("check", reason) { if (awake.isHeld) awake.release() }
    }

    private fun alarm() = PendingIntent.getForegroundService(this, 2, Intent(this, LinkService::class.java).setAction(CHECK), PendingIntent.FLAG_IMMUTABLE)

    private fun schedule() = getSystemService(AlarmManager::class.java)
        .setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + CHECK_MS, alarm())

    /** After a restart of the phone or an update of the app. */
    class StartReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) Updates.replaced(context)
            if (PhoneBridge.wanted(context)) start(context)
        }
    }
}
