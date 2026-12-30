package dev.plexus.plexus_remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle

/**
 * The phone's version of the Dynamic Island. One lasting notification shows
 * what the sessions are doing; while something is going on, Android 16 keeps it
 * on top and as a chip in the status bar. The moments the island opens up for
 * come as notifications of their own.
 */
object Notices {
    const val LIVE_ID = 1
    private const val ALERT_ID = 2
    private const val LIVE = "live"
    private const val UPDATE_ID = 3
    private const val UPDATE = "update"

    // One channel per kind, so each can be tuned or silenced in the system's settings.
    private val KINDS = listOf(
        Triple("attention", "需要你处理", NotificationManager.IMPORTANCE_HIGH),
        Triple("done", "一轮完成", NotificationManager.IMPORTANCE_HIGH),
        Triple("maintaining", "开始整理上下文", NotificationManager.IMPORTANCE_DEFAULT),
        Triple("message", "会话之间发消息", NotificationManager.IMPORTANCE_DEFAULT),
    )
    private const val TEAL = 0xFF1E7C70.toInt()
    private const val ORANGE = 0xFFC2570C.toInt()

    private var shown: Map<String, Any?> = mapOf("title" to "Plexus", "text" to "正在连接电脑")

    /** The user swiped it away: it stays away until the next thing starts, or the app is opened. */
    private var dismissed = false

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun prepare(context: Context) {
        val channels = KINDS.map { (id, name, importance) -> NotificationChannel(id, name, importance) } +
            NotificationChannel(LIVE, "会话状态", NotificationManager.IMPORTANCE_LOW).apply {
                description = "常驻显示哪些会话在工作。接收通知时需要它。"
                setShowBadge(false)
            } + NotificationChannel(UPDATE, "应用更新完成", NotificationManager.IMPORTANCE_HIGH)
        manager(context).createNotificationChannels(channels)
    }

    fun appOpened(context: Context) {
        dismissed = false
        manager(context).cancel(UPDATE_ID)
    }

    fun live(context: Context, next: Map<String, Any?>) {
        val started = next["active"] == true && shown["active"] != true
        val calls = next["attention"] == true && shown["attention"] != true
        shown = next
        if (started || calls) dismissed = false
        if (LinkService.running && !dismissed) manager(context).notify(LIVE_ID, liveNotice(context))
    }

    fun liveNotice(context: Context): Notification {
        val active = shown["active"] == true
        val attention = shown["attention"] == true
        val percent = (shown["percent"] as? Number)?.toInt()
        val color = if (attention) ORANGE else TEAL
        val builder = Notification.Builder(context, LIVE)
            // What the status bar and the phone makers' islands show beside the chip's words.
            .setSmallIcon(if (active && percent != null) RingIcons.of(percent, attention) else R.drawable.ic_notice)
            .setColor(color)
            .setContentTitle(shown["title"] as String)
            .setContentText(shown["text"] as String?)
            .setContentIntent(open(context, shown["session"] as String?, 0))
            .setDeleteIntent(PendingIntent.getBroadcast(context, 1, Intent(context, DismissedReceiver::class.java), PendingIntent.FLAG_IMMUTABLE))
            .setCategory(if (active) Notification.CATEGORY_PROGRESS else Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(plain(context, LIVE, "Plexus", if (active) "有会话在工作" else "已连接"))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
        (shown["lines"] as? List<*>)?.takeIf { it.size > 1 }?.let { lines ->
            builder.setStyle(Notification.BigTextStyle().bigText(lines.joinToString("\n")))
        }
        if (active && percent != null) builder.setLargeIcon(ring(context, percent, color))
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        if (Build.VERSION.SDK_INT >= 36 && active) {
            (shown["chip"] as? String)?.let { builder.setShortCriticalText(it) }
            builder.addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
        }
        return builder.build()
    }

    fun alert(context: Context, alert: Map<String, Any?>) {
        val address = alert["address"] as String
        val notice = Notification.Builder(context, alert["kind"] as String)
            .setSmallIcon(R.drawable.ic_notice)
            .setColor(if (alert["kind"] == "attention") ORANGE else TEAL)
            .setContentTitle(alert["title"] as String)
            .setContentText(alert["text"] as String)
            .setContentIntent(open(context, alert["session"] as String?, address.hashCode()))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(plain(context, alert["kind"] as String, "Plexus", "有会话更新"))
            .setWhen(((alert["at"] as? Number)?.toLong() ?: Long.MAX_VALUE).coerceAtMost(System.currentTimeMillis())) // The two clocks differ a little.
            .setShowWhen(true)
            .setAutoCancel(true)
            .build()
        // One per session: what it says now replaces what it said before.
        manager(context).notify(address, ALERT_ID, notice)
    }

    /** After an update the user asked for: the way back into the app. */
    fun updated(context: Context, version: String) {
        prepare(context)
        manager(context).notify(UPDATE_ID, Notification.Builder(context, UPDATE).setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setContentTitle("Plexus 已更新到 $version").setContentText("点这里打开").setContentIntent(open(context, null, UPDATE_ID)).setAutoCancel(true).build())
    }

    fun cancel(context: Context, address: String?) {
        if (address != null) return manager(context).cancel(address, ALERT_ID)
        for (notice in manager(context).activeNotifications) if (notice.id == ALERT_ID) manager(context).cancel(notice.tag, ALERT_ID)
    }

    private fun plain(context: Context, channel: String, title: String, text: String) =
        Notification.Builder(context, channel).setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setContentTitle(title).setContentText(text).build()

    private fun open(context: Context, session: String?, code: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("session", session)
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** The context ring of the island: how full the leading session is. */
    private fun ring(context: Context, percent: Int, color: Int): Icon {
        val size = (48 * context.resources.displayMetrics.density).toInt()
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val line = size * 0.11f
        val box = RectF(line, line, size - line, size - line)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = line; strokeCap = Paint.Cap.ROUND }
        canvas.drawOval(box, paint.apply { this.color = color and 0x00FFFFFF or 0x33000000 })
        canvas.drawArc(box, -90f, 3.6f * percent.coerceIn(1, 100), false, paint.apply { this.color = color })
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; textAlign = Paint.Align.CENTER; textSize = size * 0.3f; isFakeBoldText = true }
        canvas.drawText("$percent", size / 2f, size / 2f - (text.ascent() + text.descent()) / 2, text)
        return Icon.createWithBitmap(bitmap)
    }

    class DismissedReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            dismissed = true
        }
    }
}
