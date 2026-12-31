package dev.plexus.plexus_remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.widget.RemoteViews

/**
 * The phone's version of the Dynamic Island. A lasting notification has a row
 * for every session, as the open island on the computer. Where Android 16 draws
 * the closed island (as a chip, on some phones an island), that takes a second
 * one: Android allows it only in its fixed layout, which has room for one
 * picture and takes every colour out of the text.
 *
 * The moments the island opens up for are shown by the app itself (Island), if
 * it may. Otherwise, and while nobody looks, they come as notifications, one per
 * session. On phones with an island each begins as an island of its own, which
 * the phone opens up by itself (islands open for what is new, not for a change
 * of what is there), and then stays as a plain one until it was seen.
 */
object Notices {
    const val LIVE_ID = 1
    private const val ALERT_ID = 2
    private const val LIVE = "live"

    // Another importance: Android puts two silent ones of an app into a group, which shows only their words.
    private const val LIST = "list"
    private const val UPDATE_ID = 3
    private const val UPDATE = "update"
    private const val GROUP_ID = 4
    private const val LIST_ID = 5
    private const val ROWS = 6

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
    private val STATES = mapOf(
        "attention" to R.color.state_attention, "maintaining" to R.color.state_maintaining, "running" to R.color.state_running,
        "quota" to R.color.state_quota, "idle" to R.color.state_idle, "message" to R.color.state_message,
    )

    private var shown: Map<String, Any?> = mapOf("title" to "Plexus", "text" to "正在连接电脑")

    /** What the user swiped away stays away until the next thing starts, or the app is opened. */
    private val away = mutableSetOf<Int>()

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun prepare(context: Context) {
        val channels = KINDS.map { NotificationChannel(it.id, it.name, NotificationManager.IMPORTANCE_HIGH).apply { if (it.quiet) { setSound(null, null); enableVibration(false) } } } +
            NotificationChannel(LIVE, "会话状态", NotificationManager.IMPORTANCE_LOW).apply {
                description = "常驻显示哪些会话在工作。接收通知时需要它。"
                setShowBadge(false)
            } + NotificationChannel(LIST, "会话列表", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "系统的岛或状态栏里已有会话状态时，另在通知栏里列出每个会话。"
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            } + NotificationChannel(UPDATE, "应用更新完成", NotificationManager.IMPORTANCE_HIGH)
        manager(context).createNotificationChannels(channels)
        GONE.forEach(manager(context)::deleteNotificationChannel)
    }

    fun appOpened(context: Context) {
        away.clear()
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
        if (started || calls) away.clear()
        Island.update(maps("rows"), shown["counts"] as String? ?: "")
        if (!LinkService.running) return
        if (LIVE_ID !in away) manager(context).notify(LIVE_ID, liveNotice(context))
        // One session has the first notification to itself.
        if (!pins(context) || maps("rows").size < 2) manager(context).cancel(LIST_ID) else if (LIST_ID !in away) manager(context).notify(LIST_ID, listNotice(context, LIST_ID))
    }

    fun ended(context: Context) = manager(context).cancel(LIST_ID)

    /** Whether Android draws the closed island from the lasting notification. */
    private fun pins(context: Context) = shown["active"] == true && Build.VERSION.SDK_INT >= 36 && manager(context).canPostPromotedNotifications()

    fun liveNotice(context: Context): Notification {
        if (!pins(context)) return listNotice(context, LIVE_ID)
        val rings = maps("rings").map(Ring::of)
        val builder = lasting(context, LIVE_ID)
            // What the status bar and the phone makers' islands show beside the chip's words.
            .setSmallIcon(RingIcons.of(context, rings))
            // The panel shows the icon in one colour: that of the state which matters most.
            .setColor(listOf("attention", "maintaining", "running").firstOrNull { state -> rings.any { it.state == state } }?.let { color(context, it) } ?: TEAL)
            .setContentTitle(shown["title"] as String)
            .setContentText(shown["text"] as String?)
        if (rings.isNotEmpty()) builder.setLargeIcon(Rings.picture(context, rings, dark(context)))
        promote(builder, shown["chip"] as String?)
        return builder.build()
    }

    /** The open island as a notification, drawn like on the computer: a ring, the name, and the state in its colour. */
    private fun listNotice(context: Context, id: Int): Notification {
        val rows = maps("rows")
        val rings = maps("rings").map(Ring::of)
        val builder = lasting(context, id)
            .setSmallIcon(R.drawable.ic_notice)
            .setColor(TEAL)
            .setContentTitle(shown["title"] as String)
            .setContentText(shown["text"] as String?)
        if (id == LIST_ID) builder.setGroup("list") // Not one with the closed island.
        if (rows.size == 1) builder.setCustomContentView(row(context, rows.single()))
        if (rows.size > 1) {
            val closed = RemoteViews(context.packageName, R.layout.notice_closed)
            closed.setTextViewText(R.id.counts, shown["chip"] as String?)
            // Nothing at work: the logo, and how many are idle.
            if (rings.isEmpty()) closed.setImageViewResource(R.id.rings, R.drawable.ic_mark) else closed.picture(context, R.id.rings) { dark -> Rings.strip(context, rings, 22, dark) }
            val open = RemoteViews(context.packageName, R.layout.notice_list)
            // Who waits or works comes first when there is no room for all; the order stays the island's.
            val picked = if (rows.size > ROWS) rows.sortedBy { ORDER.indexOf(it["state"]).takeIf { at -> at >= 0 } ?: ORDER.size }.take(ROWS - 1).toSet() else rows.toSet()
            for (row in rows) if (row in picked) open.addView(R.id.rows, row(context, row))
            if (picked.size < rows.size) open.addView(R.id.rows, RemoteViews(context.packageName, R.layout.notice_more).apply { setTextViewText(R.id.more, "还有 ${rows.size - picked.size} 个会话") })
            builder.setCustomContentView(closed).setCustomBigContentView(open)
        }
        return builder.build()
    }

    private val ORDER = listOf("attention", "maintaining", "running", "quota", "paused", "idle")

    private fun lasting(context: Context, id: Int): Notification.Builder {
        val builder = Notification.Builder(context, if (id == LIST_ID) LIST else LIVE)
            .setContentIntent(if (Island.ready(context)) PendingIntent.getBroadcast(context, 0, Intent(context, Island.OpenReceiver::class.java), PendingIntent.FLAG_IMMUTABLE) else open(context, shown["session"] as String?, 0))
            .setDeleteIntent(PendingIntent.getBroadcast(context, id, Intent(context, DismissedReceiver::class.java).putExtra("id", id), PendingIntent.FLAG_IMMUTABLE))
            .setCategory(if (shown["active"] == true) Notification.CATEGORY_PROGRESS else Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(plain(context, LIVE, "Plexus", if (shown["going"] == true) "有会话在工作" else "已连接"))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder
    }

    /** One session, as a row of the open island. */
    private fun row(context: Context, row: Map<String, Any?>) = strip(context, Ring.of(row), row["name"] as String?, row["about"] as String?, row["word"] as String?, row["state"] as String?).apply {
        setOnClickPendingIntent(R.id.row, open(context, row["session"] as String?, (row["address"] as String).hashCode()))
    }

    private fun strip(context: Context, ring: Ring, name: String?, detail: String?, word: String?, state: String?) = RemoteViews(context.packageName, R.layout.notice_row).apply {
        picture(context, R.id.ring) { dark -> Rings.figure(context, ring, 34, dark) }
        setTextViewText(R.id.name, name)
        setTextViewText(R.id.detail, detail)
        setTextViewText(R.id.state, word)
        val color = STATES[state] ?: R.color.state_paused
        if (Build.VERSION.SDK_INT >= 31) {
            setColor(R.id.state, "setTextColor", color)
            setColorStateList(R.id.state, "setBackgroundTintList", color)
        } else setTextColor(R.id.state, context.getColor(color))
    }

    /** A picture for the light and the dark panel. */
    private fun RemoteViews.picture(context: Context, view: Int, draw: (Boolean) -> android.graphics.Bitmap) =
        if (Build.VERSION.SDK_INT >= 31) setIcon(view, "setImageIcon", Icon.createWithBitmap(draw(false)), Icon.createWithBitmap(draw(true))) else setImageViewBitmap(view, draw(dark(context)))

    private fun dark(context: Context) = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private fun color(context: Context, state: String) = context.getColor(STATES[state] ?: R.color.state_paused)

    @Suppress("UNCHECKED_CAST")
    private fun maps(key: String) = (shown[key] as? List<Map<String, Any?>>).orEmpty()

    private fun promote(builder: Notification.Builder, chip: String?) {
        if (Build.VERSION.SDK_INT < 36) return
        chip?.let { builder.setShortCriticalText(it) }
        builder.addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
    }

    // ——— The moments it opens up for ———
    private val main = Handler(Looper.getMainLooper())

    /** The latest alert of each session that is still open as an island. */
    private val islands = mutableMapOf<String, Any>()

    fun alert(context: Context, alert: Map<String, Any?>) {
        val address = alert["address"] as String
        islands.remove(address)
        if (Island.alert(context, alert)) {
            // Seen as it happens; what stays for later makes no noise.
            if (alert["sample"] != true) post(context, address, settled(context, alert), quietly = true)
            return
        }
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

    private fun settled(context: Context, alert: Map<String, Any?>): Notification.Builder {
        val card = strip(context, ringOf(alert), alert["title"] as String, alert["text"] as String?, alert["chip"] as String?, stateOf(alert))
        return base(context, alert, alert["kind"] as String)
            .setWhen(((alert["at"] as? Number)?.toLong() ?: Long.MAX_VALUE).coerceAtMost(System.currentTimeMillis())) // The two clocks differ a little.
            .setShowWhen(true)
            .setAutoCancel(true)
            .setLargeIcon(null as Icon?)
            .setCustomContentView(card)
            .setCustomBigContentView(card)
    }

    private fun post(context: Context, address: String, notice: Notification.Builder, quietly: Boolean = false) {
        val head = Notification.Builder(context, "done").setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setGroup(GROUP).setGroupSummary(true).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
            .setContentIntent(open(context, null, GROUP_ID)).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE)
        manager(context).notify(GROUP_ID, head.build())
        manager(context).notify(address, ALERT_ID, notice.setGroup(GROUP).setGroupAlertBehavior(if (quietly) Notification.GROUP_ALERT_SUMMARY else Notification.GROUP_ALERT_CHILDREN).build())
    }

    /** What the user can see for themselves: does it open up on this phone? */
    fun tryOut(context: Context) {
        prepare(context)
        val sample = mapOf("kind" to "done", "address" to "try", "session" to null, "title" to "弹出测试", "text" to "看到这张卡片，说明弹出正常", "chip" to "完成", "percent" to 42, "level" to "normal", "sample" to true)
        main.postDelayed({ alert(context, sample) }, TRY_MS)
    }

    private fun base(context: Context, alert: Map<String, Any?>, kind: String): Notification.Builder {
        val channel = CHANNEL[kind] ?: "done"
        val rings = listOf(alert).filter { it["percent"] is Number }.map(::ringOf)
        val builder = Notification.Builder(context, channel)
            .setSmallIcon(RingIcons.of(context, rings))
            .setColor(color(context, stateOf(alert)))
            .setContentTitle(alert["title"] as String)
            .setContentText(alert["text"] as String)
            .setContentIntent(open(context, alert["session"] as String?, (alert["address"] as String).hashCode()))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(plain(context, channel, "Plexus", "有会话更新"))
        if (rings.isNotEmpty()) builder.setLargeIcon(Rings.picture(context, rings, dark(context)))
        return builder
    }

    /** The state it is in now: idle once a turn is done. */
    private fun stateOf(alert: Map<String, Any?>) = when (val kind = alert["kind"] as String) { "done" -> "idle"; else -> kind }
    private fun ringOf(alert: Map<String, Any?>) = Ring.of(alert + ("state" to if (alert["kind"] == "message") "running" else stateOf(alert)))

    /** After an update the user asked for: the way back into the app. */
    fun updated(context: Context, version: String) {
        prepare(context)
        manager(context).notify(UPDATE_ID, Notification.Builder(context, UPDATE).setSmallIcon(R.drawable.ic_notice).setColor(TEAL).setContentTitle("Plexus 已更新到 $version").setContentText("点这里打开").setContentIntent(open(context, null, UPDATE_ID)).setAutoCancel(true).build())
    }

    /** Takes back a session's alert, or all of them. */
    fun cancel(context: Context, address: String?) {
        Island.dismiss(address)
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

    class DismissedReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            away += intent.getIntExtra("id", LIVE_ID)
        }
    }
}
