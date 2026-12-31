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
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.text.SpannableStringBuilder
import android.text.TextPaint
import android.text.TextUtils

/**
 * The phone's version of the Dynamic Island. One lasting notification shows
 * what the sessions are doing; while something is going on, Android 16 keeps it
 * on top and as a chip in the status bar, which some phones draw as an island.
 *
 * The moments the island on the computer opens up for come as notifications of
 * their own, one per session. On such phones each begins as an island of its
 * own, which the phone opens up by itself (islands open for what is new, not for
 * a change of what is there), and then stays as a plain one until it was seen.
 */
object Notices {
    const val LIVE_ID = 1
    private const val ALERT_ID = 2
    private const val LIVE = "live"
    private const val UPDATE_ID = 3
    private const val UPDATE = "update"
    private const val GROUP_ID = 4

    // Android groups an app's notifications by itself once there are two, and then opens up the group instead of the new one.
    private const val GROUP = "sessions"

    /** Longer than any phone leaves it open, so that it is seen to close again. */
    private const val POP_MS = 8_000L
    private const val TRY_MS = 3_000L

    private class Kind(val id: String, val name: String, val quiet: Boolean = false)

    // One channel per kind, so each can be tuned or silenced in the system's settings.
    private val KINDS = listOf(Kind("attention", "需要你处理"), Kind("done", "一轮完成"), Kind("maintaining-2", "开始整理上下文", quiet = true), Kind("message-2", "会话之间发消息", quiet = true))
    private val CHANNEL = mapOf("attention" to "attention", "done" to "done", "maintaining" to "maintaining-2", "message" to "message-2")

    // Before 0.5 these two did not open up; a channel's importance cannot be raised later.
    private val GONE = listOf("maintaining", "message")

    /** These makers draw notifications their own way, and let an app's open up only once the user has allowed it. */
    val OWN_LOOK = Build.MANUFACTURER.lowercase() in setOf("xiaomi", "redmi", "poco", "oppo", "oneplus", "realme", "vivo", "iqoo", "huawei", "honor", "meizu")

    private const val TEAL = 0xFF1E7C70.toInt()
    private const val ORANGE = 0xFFC2570C.toInt()

    /** The colours of the rings, legible on light and dark cards. */
    private fun level(name: Any?) = when (name) {
        "warm" -> 0xFFD99A00.toInt()
        "high" -> 0xFFE5483D.toInt()
        else -> 0xFF1FA593.toInt()
    }

    private var shown: Map<String, Any?> = mapOf("title" to "Plexus", "text" to "正在连接电脑")

    /** The user swiped it away: it stays away until the next thing starts, or the app is opened. */
    private var dismissed = false

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun prepare(context: Context) {
        val channels = KINDS.map { NotificationChannel(it.id, it.name, NotificationManager.IMPORTANCE_HIGH).apply { if (it.quiet) { setSound(null, null); enableVibration(false) } } } +
            NotificationChannel(LIVE, "会话状态", NotificationManager.IMPORTANCE_LOW).apply {
                description = "常驻显示哪些会话在工作。接收通知时需要它。"
                setShowBadge(false)
            } + NotificationChannel(UPDATE, "应用更新完成", NotificationManager.IMPORTANCE_HIGH)
        manager(context).createNotificationChannels(channels)
        GONE.forEach(manager(context)::deleteNotificationChannel)
    }

    fun appOpened(context: Context) {
        dismissed = false
        manager(context).cancel(UPDATE_ID)
    }

    /** What keeps notifications from opening up, as far as Android tells: "quiet" (do not disturb), "off" (switched off here), or nothing. */
    fun obstacle(context: Context): String? {
        val notices = manager(context)
        if (KINDS.take(2).any { (notices.getNotificationChannel(it.id)?.importance ?: NotificationManager.IMPORTANCE_HIGH) < NotificationManager.IMPORTANCE_HIGH }) return "off"
        return if (notices.currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL) "quiet" else null
    }

    // ——— What is going on ———
    fun live(context: Context, next: Map<String, Any?>) {
        val started = next["going"] == true && shown["going"] != true
        val calls = next["attention"] == true && shown["attention"] != true
        shown = next
        if (started || calls) dismissed = false
        if (LinkService.running && !dismissed) manager(context).notify(LIVE_ID, liveNotice(context))
    }

    fun liveNotice(context: Context): Notification {
        val active = shown["active"] == true
        val attention = shown["attention"] == true
        val rings = maps("rings").map(::ringOf)
        val rows = maps("rows")
        val builder = Notification.Builder(context, LIVE)
            // What the status bar and the phone makers' islands show beside the chip's words.
            .setSmallIcon(RingIcons.of(context, rings))
            .setColor(if (attention) ORANGE else listOf("high", "warm", "normal").firstOrNull { worst -> rings.any { it.level == worst } }?.let(::level) ?: TEAL)
            .setContentTitle(shown["title"] as String)
            .setContentText(shown["text"] as String?)
            .setContentIntent(open(context, shown["session"] as String?, 0))
            .setDeleteIntent(PendingIntent.getBroadcast(context, 1, Intent(context, DismissedReceiver::class.java), PendingIntent.FLAG_IMMUTABLE))
            .setCategory(if (active) Notification.CATEGORY_PROGRESS else Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(plain(context, LIVE, "Plexus", if (shown["going"] == true) "有会话在工作" else "已连接"))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
        if (rows.isNotEmpty()) builder.setStyle(Notification.BigTextStyle().bigText(table(context, rows, beside = rings.isNotEmpty())))
        if (rings.isNotEmpty()) builder.setLargeIcon(drawRings(context, rings))
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        if (active) promote(builder, shown["chip"] as String?)
        return builder.build()
    }

    @Suppress("UNCHECKED_CAST")
    private fun maps(key: String) = (shown[key] as? List<Map<String, Any?>>).orEmpty()

    private fun promote(builder: Notification.Builder, chip: String?) {
        if (Build.VERSION.SDK_INT < 36) return
        chip?.let { builder.setShortCriticalText(it) }
        builder.addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
    }

    /**
     * The rows of the open island: the dot of the state, the name, and below it the
     * client, how full it is, and the state. From three sessions on, one line each.
     * The dots are letters with a colour of their own: Android takes the colours of
     * text away.
     */
    private fun table(context: Context, rows: List<Map<String, Any?>>, beside: Boolean): CharSequence {
        val metrics = context.resources.displayMetrics
        val width = context.resources.configuration.smallestScreenWidthDp * metrics.density
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 14 * context.resources.configuration.fontScale * metrics.density }
        val text = SpannableStringBuilder()
        for ((index, row) in rows.withIndex()) {
            if (index > 0) text.append("\n")
            val short = rows.size > 2
            val dot = DOTS[row["state"]] ?: "⚪"
            val lead = if (short && row["percent"] is Number) "$dot ${row["percent"]}% " else "$dot "
            val word = if (short && row["state"] != "running") " · ${row["word"]}" else ""
            // The first line shares its height with the picture on the right.
            val room = width * (if (index == 0 && beside) .5f else .66f) - paint.measureText(lead + word)
            text.append(lead).append(TextUtils.ellipsize(row["name"] as String, paint, room.coerceAtLeast(paint.textSize * 4), TextUtils.TruncateAt.END)).append(word)
            if (!short) text.append("\n\u3000 ").append(row["detail"] as String) // Below the name; some systems drop the indent.
        }
        return text
    }

    // The colours of the dots in the island's rings.
    private val DOTS = mapOf("attention" to "🟠", "maintaining" to "🟣", "running" to "🔵", "quota" to "🟡", "idle" to "🟢")

    // ——— The moments it opens up for ———
    private val main = Handler(Looper.getMainLooper())

    /** The latest alert of each session that is still open as an island. */
    private val islands = mutableMapOf<String, Any>()

    fun alert(context: Context, alert: Map<String, Any?>) {
        val address = alert["address"] as String
        islands.remove(address)
        if (!opens(context)) return post(context, address, settled(context, alert).apply { if (alert["sample"] == true) setTimeoutAfter(POP_MS) })
        manager(context).cancel(address, ALERT_ID) // Always a new one, never a change of an earlier one.
        val island = base(context, alert, alert["kind"] as String).setOngoing(true).setShowWhen(false)
        promote(island, alert["chip"] as String?)
        post(context, address, island)
        val turn = Any()
        islands[address] = turn
        main.postDelayed({
            if (islands.remove(address, turn) && manager(context).activeNotifications.any { it.id == ALERT_ID && it.tag == address }) {
                if (alert["sample"] == true) cancel(context, address) else post(context, address, settled(context, alert).setOnlyAlertOnce(true))
            }
        }, POP_MS)
    }

    /** With the screen on, on a phone that has an island or a chip. Otherwise a plain notification does all there is to do. */
    private fun opens(context: Context) = Build.VERSION.SDK_INT >= 36 && manager(context).canPostPromotedNotifications() && context.getSystemService(PowerManager::class.java).isInteractive

    private fun settled(context: Context, alert: Map<String, Any?>) = base(context, alert, alert["kind"] as String)
        .setWhen(((alert["at"] as? Number)?.toLong() ?: Long.MAX_VALUE).coerceAtMost(System.currentTimeMillis())) // The two clocks differ a little.
        .setShowWhen(true)
        .setAutoCancel(true)

    private fun post(context: Context, address: String, notice: Notification.Builder) {
        val head = Notification.Builder(context, "done").setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setGroup(GROUP).setGroupSummary(true).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
            .setContentIntent(open(context, null, GROUP_ID)).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE)
        manager(context).notify(GROUP_ID, head.build())
        manager(context).notify(address, ALERT_ID, notice.setGroup(GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN).build())
    }

    /** What the user can see for themselves: does it open up on this phone? */
    fun tryOut(context: Context) {
        prepare(context)
        val sample = mapOf("kind" to "done", "address" to "try", "session" to null, "title" to "弹出测试", "text" to "看到这张卡片，说明弹出正常", "chip" to "完成", "percent" to 42, "level" to "normal", "sample" to true)
        main.postDelayed({ alert(context, sample) }, TRY_MS)
    }

    private fun base(context: Context, alert: Map<String, Any?>, kind: String): Notification.Builder {
        val channel = CHANNEL[kind] ?: "done"
        // The dot of the state it is in now: green once a turn is done.
        val rings = listOf(alert).filter { it["percent"] is Number }.map { ringOf(it + ("state" to when (kind) { "done" -> "idle"; "message" -> "running"; else -> kind })) }
        val builder = Notification.Builder(context, channel)
            .setSmallIcon(RingIcons.of(context, rings))
            .setColor(if (kind == "attention") ORANGE else rings.firstOrNull()?.let { level(it.level) } ?: TEAL)
            .setContentTitle(alert["title"] as String)
            .setContentText(alert["text"] as String)
            .setContentIntent(open(context, alert["session"] as String?, (alert["address"] as String).hashCode()))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(plain(context, channel, "Plexus", "有会话更新"))
        if (rings.isNotEmpty()) builder.setLargeIcon(drawRings(context, rings))
        return builder
    }

    /** After an update the user asked for: the way back into the app. */
    fun updated(context: Context, version: String) {
        prepare(context)
        manager(context).notify(UPDATE_ID, Notification.Builder(context, UPDATE).setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setContentTitle("Plexus 已更新到 $version").setContentText("点这里打开").setContentIntent(open(context, null, UPDATE_ID)).setAutoCancel(true).build())
    }

    /** Takes back a session's alert, or all of them. */
    fun cancel(context: Context, address: String?) {
        val (over, left) = manager(context).activeNotifications.filter { it.id == ALERT_ID }.partition { address == null || it.tag == address }
        over.forEach { manager(context).cancel(it.tag, ALERT_ID) }
        if (left.isEmpty()) manager(context).cancel(GROUP_ID)
    }

    private fun plain(context: Context, channel: String, title: String, text: String) =
        Notification.Builder(context, channel).setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setContentTitle(title).setContentText(text).build()

    private fun open(context: Context, session: String?, code: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("session", session)
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    // ——— Rings ———
    private fun ringOf(row: Map<String, Any?>) = Ring((row["percent"] as? Number)?.toInt()?.coerceIn(0, 100), row["level"] as? String ?: "normal", row["state"] as? String ?: "running")

    /**
     * The rings side by side, each with its number, as in the island. Android
     * leaves room for a picture up to 16:9. What the makers with a look of their
     * own do with a wide one is not known, so there they share a square.
     */
    private fun drawRings(context: Context, rings: List<Ring>): Icon {
        val shown = rings.take(3)
        val height = 48 * context.resources.displayMetrics.density
        val width = if (shown.size == 1 || OWN_LOOK) height else height * 16 / 9
        val gap = height * .06f
        val columns = if (OWN_LOOK) shown.size.coerceAtMost(2) else shown.size
        val each = ((width - gap * (columns - 1)) / columns).coerceAtMost(height * .96f)
        val lines = (shown.size + columns - 1) / columns
        val bitmap = Bitmap.createBitmap(width.toInt(), height.toInt(), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        for ((index, ring) in shown.withIndex()) {
            val line = index / columns
            val inLine = (shown.size - line * columns).coerceAtMost(columns)
            val left = (width - inLine * each - (inLine - 1) * gap) / 2 + (index % columns) * (each + gap)
            val top = (height - lines * each - (lines - 1) * gap) / 2 + line * (each + gap)
            drawRing(canvas, left, top, each, ring)
        }
        return Icon.createWithBitmap(bitmap)
    }

    private fun drawRing(canvas: Canvas, left: Float, top: Float, size: Float, ring: Ring) {
        val line = size * .1f
        val box = RectF(left + line * .6f, top + line * .6f, left + size - line * .6f, top + size - line * .6f)
        val color = level(ring.level)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = line; strokeCap = Paint.Cap.ROUND }
        canvas.drawOval(box, paint.apply { this.color = color and 0x00FFFFFF or 0x38000000 })
        val percent = ring.percent ?: return
        canvas.drawArc(box, -90f, 3.6f * percent.coerceAtLeast(1), false, paint.apply { this.color = color })
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; textAlign = Paint.Align.CENTER; textSize = size * .36f; isFakeBoldText = true }
        canvas.drawText("$percent", box.centerX(), box.centerY() - (text.ascent() + text.descent()) / 2, text)
    }

    class DismissedReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            dismissed = true
        }
    }
}
