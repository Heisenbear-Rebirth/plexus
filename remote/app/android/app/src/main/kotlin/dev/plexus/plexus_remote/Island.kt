package dev.plexus.plexus_remote

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.view.Choreographer
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The open island. Phones draw the closed one in the status bar, from the
 * lasting notification, but open it only in a fixed layout without pictures or
 * colours of an app's own. So the app draws the open one itself, over other
 * apps, looking and moving as on the computer (public/island.css): a black
 * shape that grows out of the closed island into the news of one session, and
 * further into the list of all. There is no window while nothing is open.
 */
object Island {
    private val main = Handler(Looper.getMainLooper())
    private var card: Card? = null
    private var rows: List<Map<String, Any?>> = emptyList()
    private var summary = ""

    fun wanted(context: Context) = prefs(context).getBoolean("island", true)

    fun want(context: Context, on: Boolean) {
        prefs(context).edit().putBoolean("island", on).apply()
        if (!on) dismiss(null)
    }

    fun permitted(context: Context) = Settings.canDrawOverlays(context)
    fun ready(context: Context) = wanted(context) && permitted(context)

    /** HyperOS asks separately whether an app may open a page from outside of it. Null where there is no such question. */
    fun mayOpen(context: Context): Boolean? {
        if (Build.MANUFACTURER.lowercase() !in setOf("xiaomi", "redmi", "poco")) return null
        return try {
            val check = AppOpsManager::class.java.getMethod("checkOpNoThrow", Int::class.java, Int::class.java, String::class.java)
            check.invoke(context.getSystemService(AppOpsManager::class.java), 10021, Process.myUid(), context.packageName) == AppOpsManager.MODE_ALLOWED
        } catch (_: ReflectiveOperationException) {
            null
        }
    }

    /** Shows one session's news for a few seconds. False if it cannot be seen now; then a notification has to do it. */
    fun alert(context: Context, alert: Map<String, Any?>): Boolean {
        val shown = card
        if (shown == null && !fits(context)) return false
        if (shown?.listing == true) return true // It is in the list.
        if (alert["kind"] == "message" && shown?.waiting == true) return true
        (shown ?: show(context) ?: return false).alert(alert)
        return true
    }

    /** Opens the list, or the app where the list cannot be shown. */
    fun open(context: Context) {
        val shown = card ?: if (rows.isNotEmpty() && fits(context)) show(context) else null
        shown?.list(rows, summary) ?: enter(context, null)
    }

    fun update(rows: List<Map<String, Any?>>, summary: String) {
        this.rows = rows
        this.summary = summary
        card?.takeIf { it.listing }?.let { if (rows.isEmpty()) it.close() else it.list(rows, summary) }
    }

    /** Takes a session's news back, or closes the island whatever it shows. */
    fun dismiss(address: String?) {
        card?.takeIf { address == null || it.about == address }?.close()
    }

    fun enter(context: Context, session: String?) {
        context.startActivity(Intent(context, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("session", session))
    }

    private fun prefs(context: Context) = context.getSharedPreferences("plexus", Context.MODE_PRIVATE)

    /** Someone is looking at the phone, holds it upright, and has unlocked it: no window of an app covers the lock screen. */
    private fun fits(context: Context) = ready(context) && context.getSystemService(PowerManager::class.java).isInteractive &&
        !context.getSystemService(KeyguardManager::class.java).isKeyguardLocked && context.resources.configuration.orientation != Configuration.ORIENTATION_LANDSCAPE

    private fun show(app: Context): Card? {
        val context = if (Build.VERSION.SDK_INT >= 30) app.createDisplayContext(app.getSystemService(android.hardware.display.DisplayManager::class.java).getDisplay(0)).createWindowContext(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, null) else app
        val next = Card(context, context.getSystemService(WindowManager::class.java))
        if (!next.enter()) return null
        // It would be there again after unlocking the phone.
        val off = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = next.leave()
        }
        app.registerReceiver(off, IntentFilter(Intent.ACTION_SCREEN_OFF))
        next.onGone = {
            app.unregisterReceiver(off)
            if (card === next) card = null
        }
        card = next
        return next
    }

    // ——— What it looks like ———
    private enum class Mode { CLOSED, ALERT, LIST }

    private const val ALERT_MS = 4_200L
    private const val MESSAGE_MS = 3_200L
    private const val WAITING_MS = 10_000L
    private const val BOUNCE = .3f
    private const val ACCENT = 0xFF2EC4B0.toInt()
    private fun ago(at: Long): String {
        val minutes = ((System.currentTimeMillis() - at) / 60_000f).roundToInt()
        return if (minutes < 1) "刚刚" else if (minutes < 60) "$minutes 分钟前" else "${(minutes / 60f).roundToInt()} 小时前"
    }

    private fun Int.faint(alpha: Int) = this and 0xFFFFFF or (alpha shl 24)

    @SuppressLint("ViewConstructor")
    private class Card(context: Context, private val windows: WindowManager) : FrameLayout(context) {
        private val density = resources.displayMetrics.density
        private fun dp(value: Number) = value.toFloat() * density
        private fun px(value: Number) = dp(value).roundToInt()

        var onGone = {}
        var about: String? = null
            private set
        var waiting = false
            private set
        private var session: String? = null
        private var mode = Mode.CLOSED
        val listing get() = mode == Mode.LIST

        // Where it comes from, the middle of the status bar, and where it opens, right below.
        private val bar = barHeight()
        private val screen = if (Build.VERSION.SDK_INT >= 30) windows.currentWindowMetrics.bounds.width() else resources.displayMetrics.widthPixels
        private val top = bar + dp(4)
        private val wide = min(screen - dp(24), dp(420))
        private val pillHeight = dp(34)
        private val y = Spring(((bar - pillHeight) / 2).coerceAtLeast(dp(4)), .1f)
        private val home = y.value
        private val w = Spring(dp(120), .1f)
        private val h = Spring(pillHeight, .1f)
        private val r = Spring(pillHeight / 2, .1f)
        private val press = Spring(1f, .0005f)
        private val alertIn = Spring(0f, .002f)
        private val listIn = Spring(0f, .002f)
        private val springs = listOf(y, w, h, r, press, alertIn, listIn)
        private val still = !ValueAnimator.areAnimatorsEnabled()

        private val rect = Rect()
        private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 1f; color = 0x24FFFFFF }
        private val shape = object : FrameLayout(context) {
            override fun dispatchDraw(canvas: Canvas) {
                super.dispatchDraw(canvas)
                canvas.drawRoundRect(rect.left + .5f, rect.top + .5f, rect.right - .5f, rect.bottom - .5f, r.value, r.value, rim)
            }
        }.apply {
            background = ColorDrawable(Color.BLACK)
            elevation = dp(10)
            clipToOutline = true
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(rect, r.value.coerceAtLeast(0f))
            }
        }

        private val alertRing = RingView(context)
        private val alertMark = mark(36)
        private val alertTitle = text(15, 600, Rings.LABEL)
        private val alertText = text(13, 400, Rings.DETAIL)
        private val alertBadge = badge()
        private val alertLayer = line(px(16), px(18)).apply {
            minimumHeight = px(72)
            addView(FrameLayout(context).apply { addView(alertRing, px(40), px(40)); addView(alertMark, LayoutParams(px(36), px(36), Gravity.CENTER)) }, px(40), px(40))
            addView(column(alertTitle, alertText), copy())
            addView(alertBadge)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        private val counts = text(12, 400, Rings.DETAIL)
        private val table = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        private val scroll = ScrollView(context).apply { isVerticalScrollBarEnabled = false; overScrollMode = View.OVER_SCROLL_NEVER; addView(table) }
        private val listLayer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(10), px(14), px(10), px(6))
            addView(line(px(8), px(8)).apply {
                addView(mark(18), px(18), px(18))
                addView(text(14, 600, Rings.LABEL).apply { text = "Plexus" }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = px(8) })
                addView(counts)
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = px(8) })
            addView(scroll)
            addView(text(13, 600, Rings.DETAIL).apply {
                text = "打开 Plexus"
                gravity = Gravity.CENTER
                setPadding(px(18), 0, px(18), 0)
                background = pressable(22)
                setOnClickListener { go(null) }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, px(44)).apply { gravity = Gravity.CENTER_HORIZONTAL })
        }
        private val rows = mutableMapOf<String, Row>()

        init {
            shape.addView(alertLayer, LayoutParams(wide.toInt(), ViewGroup.LayoutParams.WRAP_CONTENT))
            shape.addView(listLayer, LayoutParams(wide.toInt(), ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(shape, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            place()
        }

        // ——— The window ———
        private val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, 1, if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else 0,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP
            title = "Plexus"
            layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            if (Build.VERSION.SDK_INT >= 30) fitInsetsTypes = 0
        }

        private var there = false // The view itself is attached only with the first frame.
        fun enter() = try {
            windows.addView(this, params)
            there = true
            true
        } catch (_: WindowManager.BadTokenException) {
            false
        } catch (_: SecurityException) {
            false
        }

        /** At once, without a motion. */
        fun leave() {
            if (!there) return
            there = false
            main.removeCallbacks(timeout)
            Choreographer.getInstance().removeFrameCallback(frame)
            windows.removeViewImmediate(this)
            onGone()
        }

        // The window is as high as what it shows: touches below it belong to the app underneath.
        private fun reach(height: Float) {
            val needed = (top + height + dp(28)).toInt()
            if (params.height == needed) return
            params.height = needed
            if (there) windows.updateViewLayout(this, params)
        }

        @Suppress("DEPRECATION")
        private fun barHeight(): Float {
            if (Build.VERSION.SDK_INT >= 30) return windows.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout()).top.toFloat()
            @SuppressLint("InternalInsetResource", "DiscouragedApi")
            val id = resources.getIdentifier("status_bar_height", "dimen", "android")
            return if (id == 0) dp(24) else resources.getDimension(id)
        }

        // ——— What it says ———
        fun alert(alert: Map<String, Any?>) {
            val kind = alert["kind"] as String
            about = alert["address"] as String?
            session = alert["session"] as String?
            waiting = kind == "attention"
            val external = alert["percent"] == null && kind == "message"
            alertMark.visibility = if (external) View.VISIBLE else View.GONE
            alertRing.visibility = if (external) View.GONE else View.VISIBLE
            alertRing.show(Ring.of(alert))
            alertTitle.text = alert["title"] as String
            alertText.text = alert["text"] as String?
            alertBadge.say(alert["chip"] as String? ?: "需要你", when (kind) { "done" -> Rings.state("idle"); "message" -> ACCENT; else -> Rings.state(kind) })
            // News while it is open: the shape stays, and gives a little.
            if (mode == Mode.ALERT && !still) press.velocity = 1.2f
            aim(Mode.ALERT)
            alertRing.play(150)
            stay()
        }

        fun list(entries: List<Map<String, Any?>>, summary: String) {
            val opening = mode != Mode.LIST
            counts.text = summary
            val shown = entries.map { entry -> rows.getOrPut(entry["address"] as String) { Row() }.apply { show(entry) } }
            rows.values.retainAll(shown.toSet())
            if (shown.size != table.childCount || shown.indices.any { table.getChildAt(it) !== shown[it] }) {
                table.removeAllViews()
                shown.forEach { table.addView(it, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = if (table.childCount == 0) 0 else px(2) }) }
            }
            about = null
            waiting = false
            main.removeCallbacks(timeout)
            aim(Mode.LIST)
            if (opening) shown.forEachIndexed { i, row -> row.ring.play(110 + 45 * i) }
        }

        fun close() = aim(Mode.CLOSED)

        private fun go(session: String?) {
            close()
            Island.enter(context.applicationContext, session)
        }

        private inner class Row : LinearLayout(context) {
            val ring = RingView(context)
            private val name = text(15, 600, Rings.LABEL)
            private val detail = text(12.5f, 400, Rings.DETAIL)
            private val state = badge()

            init {
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = px(56)
                setPadding(px(8), px(6), px(8), px(6))
                background = pressable(14)
                addView(ring, px(36), px(36))
                addView(column(name, detail), copy())
                addView(state)
            }

            fun show(row: Map<String, Any?>) {
                ring.show(Ring.of(row))
                name.text = row["name"] as String?
                detail.text = (row["at"] as? Number)?.let { "${row["client"]} · ${ago(it.toLong())}" } ?: row["about"] as String?
                state.say(row["word"] as String? ?: "", Rings.state(row["state"] as String))
                setOnClickListener { go(row["session"] as String?) }
            }
        }

        // ——— The shape's motion ———
        private fun aim(next: Mode, speed: Float = 0f) {
            if (!there || next == Mode.CLOSED && mode == Mode.CLOSED) return
            val from = mode
            mode = next
            val exact = MeasureSpec.makeMeasureSpec(wide.toInt(), MeasureSpec.EXACTLY)
            val free = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
            val height = when (next) {
                Mode.CLOSED -> pillHeight
                Mode.ALERT -> alertLayer.run { measure(exact, free); measuredHeight.toFloat() }
                Mode.LIST -> {
                    table.measure(MeasureSpec.makeMeasureSpec(wide.toInt() - px(20), MeasureSpec.EXACTLY), free)
                    val most = (resources.displayMetrics.heightPixels * .6f).toInt()
                    val room = min(table.measuredHeight, most)
                    if (scroll.layoutParams.height != room) scroll.layoutParams = (scroll.layoutParams as LinearLayout.LayoutParams).apply { this.height = room }
                    listLayer.run { measure(exact, free); measuredHeight.toFloat() }
                }
            }
            if (next != Mode.CLOSED) reach(maxOf(height, h.value))
            // It arrives with a little bounce, as on the computer, and leaves without.
            val (duration, bounce) = when (next) { Mode.ALERT -> .5f to BOUNCE + .1f; Mode.LIST -> .5f to BOUNCE; Mode.CLOSED -> .36f to 0f }
            y.to(if (next == Mode.CLOSED) home else top, duration, if (next == Mode.CLOSED) 0f else .15f)
            if (speed != 0f) (if (speed < 0) y else h).velocity = speed
            w.to(if (next == Mode.CLOSED) dp(120) else wide, duration, bounce / 2)
            h.to(height, duration, bounce)
            r.to(when (next) { Mode.CLOSED -> pillHeight / 2; Mode.ALERT -> min(dp(30), height / 2); Mode.LIST -> dp(28) }, duration)
            press.to(1f, .3f)
            alertIn.to(if (next == Mode.ALERT) 1f else 0f, if (next == Mode.ALERT) .4f else .22f)
            listIn.to(if (next == Mode.LIST) 1f else 0f, if (next == Mode.LIST) .4f else .22f)
            alertLayer.importantForAccessibility = if (next == Mode.ALERT) View.IMPORTANT_FOR_ACCESSIBILITY_YES else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            listLayer.visibility = if (next == Mode.LIST || from == Mode.LIST) View.VISIBLE else View.INVISIBLE
            if (still) {
                // Without motion: only a fade.
                springs.forEach { it.jump(it.target) }
                if (from == Mode.CLOSED) { alpha = 0f; animate().alpha(1f).setDuration(160).start() }
            }
            if (next == Mode.CLOSED) main.removeCallbacks(timeout)
            wake()
        }

        private var last = 0L
        private val frame = Choreographer.FrameCallback { now -> tick(now) }
        private var moving = false
        private fun wake() {
            if (moving) return
            moving = true
            last = 0L
            Choreographer.getInstance().postFrameCallback(frame)
        }

        private fun tick(now: Long) {
            val seconds = if (last == 0L) 1 / 120f else ((now - last) / 1e9f).coerceIn(.001f, .064f)
            last = now
            moving = springs.count { it.step(seconds) } > 0
            place()
            if (mode == Mode.CLOSED && (!moving || shape.alpha == 0f && h.velocity <= 0)) {
                moving = false
                return leave()
            }
            if (moving) Choreographer.getInstance().postFrameCallback(frame)
        }

        private fun place() {
            val middle = screen / 2f
            rect.set((middle - w.value / 2).roundToInt(), y.value.roundToInt(), (middle + w.value / 2).roundToInt(), (y.value + h.value).roundToInt())
            shape.pivotX = middle
            shape.pivotY = rect.exactCenterY()
            shape.scaleX = press.value
            shape.scaleY = press.value
            // It melts into the closed island instead of ending beside it.
            shape.alpha = ((h.value - pillHeight * 1.08f) / (pillHeight * .5f)).coerceIn(0f, 1f)
            for ((layer, shown) in arrayOf(alertLayer to alertIn.value, listLayer to listIn.value)) {
                layer.alpha = shown.coerceIn(0f, 1f)
                layer.scaleX = .92f + .08f * shown
                layer.scaleY = layer.scaleX
                layer.pivotX = wide / 2
                layer.pivotY = 0f
                layer.translationX = middle - wide / 2
                layer.translationY = rect.top.toFloat()
            }
            shape.invalidateOutline()
            shape.invalidate()
        }

        // ——— Fingers ———
        private val timeout = Runnable { close() }
        private fun stay() {
            main.removeCallbacks(timeout)
            if (mode == Mode.ALERT) main.postDelayed(timeout, if (waiting) WAITING_MS else if (alertBadge.currentTextColor == ACCENT) MESSAGE_MS else ALERT_MS)
        }

        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var tracker: VelocityTracker? = null
        private var downX = 0f
        private var downY = 0f
        private var fromY = 0f
        private var fromH = 0f
        private var dragging = false

        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_OUTSIDE -> {
                    if (listing) close()
                    return false
                }
                MotionEvent.ACTION_DOWN -> {
                    if (mode == Mode.CLOSED) return false
                    if (!rect.contains(event.x.toInt(), event.y.toInt())) {
                        if (listing) close()
                        return false
                    }
                    main.removeCallbacks(timeout)
                    downX = event.x
                    downY = event.y
                    dragging = false
                    tracker = VelocityTracker.obtain()
                    if (mode == Mode.ALERT && !still) { press.to(.975f, .15f); wake() }
                }
            }
            tracker?.addMovement(event)
            val taken = super.dispatchTouchEvent(event)
            if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
                tracker?.recycle()
                tracker = null
                if (there && press.target != 1f) { press.to(1f, .3f, BOUNCE); wake() }
                stay()
            }
            return taken
        }

        override fun onInterceptTouchEvent(event: MotionEvent) = event.actionMasked == MotionEvent.ACTION_MOVE && begins(event)

        /** Up and down moves the island, except where the list scrolls. */
        private fun begins(event: MotionEvent): Boolean {
            if (dragging) return true
            val dx = event.x - downX
            val dy = event.y - downY
            if (abs(dy) < slop || abs(dy) < abs(dx)) return false
            if (listing && (scroll.canScrollVertically(1) || scroll.canScrollVertically(-1)) && downY > rect.top + scroll.top && downY < rect.top + scroll.bottom) return false
            dragging = true
            fromY = y.value - dy
            fromH = h.value
            return true
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_MOVE -> if (begins(event)) {
                    val dy = event.y - downY
                    // Up it goes with the finger, back to where it came from; down it stretches towards the list.
                    y.jump(min(fromY + dy, top))
                    val over = (fromY + dy - top).coerceAtLeast(0f)
                    h.jump(fromH + over * .55f * dp(200) / (dp(200) + .55f * over))
                    wake()
                }
                MotionEvent.ACTION_UP -> if (dragging) {
                    val speed = tracker?.run { computeCurrentVelocity(1000); yVelocity } ?: 0f
                    val lands = event.y - downY + speed * .099f // Where the flick would carry it.
                    when {
                        lands < -dp(28) -> aim(Mode.CLOSED, speed.coerceAtMost(0f))
                        lands > dp(44) && mode == Mode.ALERT -> { h.velocity = speed; list(Island.rows, Island.summary) }
                        else -> aim(mode, speed)
                    }
                } else if (mode == Mode.ALERT) performClick()
                MotionEvent.ACTION_CANCEL -> if (dragging) aim(mode)
            }
            return true
        }

        override fun performClick(): Boolean {
            super.performClick()
            if (mode == Mode.ALERT) go(session)
            return true
        }

        override fun onConfigurationChanged(next: Configuration?) {
            super.onConfigurationChanged(next)
            post(::leave) // Turned or folded: its measures are of another screen.
        }

        // ——— Parts ———
        private fun text(size: Number, weight: Int, color: Int) = TextView(context).apply {
            textSize = size.toFloat()
            typeface = Typeface.create(Typeface.DEFAULT, weight, false)
            setTextColor(color)
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            includeFontPadding = false
        }

        private fun badge() = text(12, 600, Rings.DETAIL).apply {
            setPadding(px(9), px(4), px(9), px(4))
            background = GradientDrawable().apply { cornerRadius = dp(99) }
        }

        private fun TextView.say(words: String, color: Int) {
            text = words
            setTextColor(color)
            (background as GradientDrawable).setColor(color.faint(0x2E))
        }

        private fun mark(size: Int) = ImageView(context).apply {
            setImageDrawable(context.getDrawable(R.drawable.ic_mark))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            minimumWidth = px(size)
        }

        private fun line(start: Int, end: Int) = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(start, 0, end, 0)
        }

        private fun column(upper: TextView, lower: TextView) = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(upper)
            addView(lower, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(3) })
        }

        private fun copy() = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = px(12); marginEnd = px(12) }

        // Answers the finger at once and lets go softly.
        private fun pressable(radius: Int) = StateListDrawable().apply {
            setExitFadeDuration(180)
            addState(intArrayOf(android.R.attr.state_pressed), GradientDrawable().apply { cornerRadius = dp(radius); setColor(0x21FFFFFF) })
            addState(intArrayOf(), ColorDrawable(Color.TRANSPARENT))
        }
    }

    /** A ring that glides to new values, and fills from empty as the island opens. */
    private class RingView(context: Context) : View(context) {
        private var ring = Ring(null, "normal", "idle")
        private val fill = Spring(0f, .05f)
        private val pop = Spring(1f, .002f)
        private var starts = 0L
        private var last = 0L
        private var counting = false

        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        fun show(next: Ring) {
            ring = next
            fill.to((next.percent ?: 0).toFloat(), .5f)
            if (!ValueAnimator.areAnimatorsEnabled()) fill.jump(fill.target)
            invalidate()
        }

        fun play(delay: Int) {
            if (!ValueAnimator.areAnimatorsEnabled()) return
            val full = fill.target
            fill.jump(0f)
            fill.to(full, .6f, BOUNCE + .15f)
            pop.jump(.5f)
            pop.to(1f, .6f, BOUNCE + .15f)
            starts = SystemClock.uptimeMillis() + delay
            last = 0L
            counting = true
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            val now = drawingTime
            var moves = now < starts
            if (!moves) {
                val seconds = if (last == 0L) 1 / 120f else ((now - last) / 1000f).coerceIn(.001f, .064f)
                moves = fill.step(seconds)
                moves = pop.step(seconds) || moves
                last = if (moves) now else 0L
            }
            val percent = ring.percent
            val passed = ((now - starts) / 480f).coerceIn(0f, 1f)
            if (passed == 1f) counting = false
            // The figure counts up without the bounce: numbers that go back read as wrong.
            val figure = if (percent == null) "" else if (counting) (percent * (1 - (1 - passed) * (1 - passed) * (1 - passed))).roundToInt().toString() else percent.toString()
            canvas.save()
            canvas.scale(pop.value, pop.value, width / 2f, height / 2f)
            Rings.draw(canvas, 0f, 0f, width.toFloat(), ring, figure, fill.value)
            canvas.restore()
            if (moves || counting) postInvalidateOnAnimation()
        }
    }

    /** The lasting notification was tapped: the list opens where the notification panel was. */
    class OpenReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val app = context.applicationContext
            main.postDelayed({ open(app) }, 240)
        }
    }
}
