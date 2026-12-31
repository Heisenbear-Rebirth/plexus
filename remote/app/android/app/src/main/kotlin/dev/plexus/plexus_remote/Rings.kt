package dev.plexus.plexus_remote

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Icon

/** One session as the island shows it: how full its context is, null if unknown; by its thresholds normal, warm or high; and its state. */
class Ring(val percent: Int?, val level: String, val state: String) {
    companion object {
        fun of(row: Map<String, Any?>) = Ring((row["percent"] as? Number)?.toInt()?.coerceIn(0, 100), row["level"] as? String ?: "normal", row["state"] as? String ?: "running")
    }
}

/**
 * The rings of the island on the computer (public/island.css and
 * context-ring.mjs): the arc is the context in use, coloured by the session's
 * thresholds; in the middle either a dot in the colour of its state or the figure.
 */
object Rings {
    const val LABEL = 0xFFF5F5F7.toInt()
    const val DETAIL = 0x9EEBEBF5.toInt()

    fun state(name: String, dark: Boolean = true) = when (name) {
        "attention" -> if (dark) 0xFFFF9F0A else 0xFFC25400
        "maintaining" -> if (dark) 0xFFBF5AF2 else 0xFF8E3CC4
        "running" -> if (dark) 0xFF0A84FF else 0xFF0066D6
        "quota" -> if (dark) 0xFFFFD60A else 0xFF8F6B00
        "idle" -> if (dark) 0xFF30D158 else 0xFF1B7F3A
        else -> if (dark) 0xFF8E8E93 else 0xFF6C6C70
    }.toInt()

    private fun arc(level: String, dark: Boolean) = when (level) {
        "warm" -> if (dark) 0xFFFFD60A else 0xFFE0A800
        "high" -> if (dark) 0xFFFF453A else 0xFFE5372C
        else -> if (dark) 0xEBFFFFFF else 0xFF3A3A3C
    }.toInt()

    private val font = Typeface.create(Typeface.DEFAULT, 600, false)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val box = RectF()

    /** `figure` stands in the middle instead of the dot; `filled` is how far the arc is while it moves. Only for the main thread. */
    fun draw(canvas: Canvas, left: Float, top: Float, size: Float, ring: Ring, figure: String? = null, filled: Float = (ring.percent ?: 0).toFloat(), dark: Boolean = true) {
        val unit = size / 44
        box.set(left + 3 * unit, top + 3 * unit, left + 41 * unit, top + 41 * unit)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 6 * unit
        paint.strokeCap = Paint.Cap.ROUND
        paint.color = if (dark) 0x29FFFFFF else 0x1F000000
        canvas.drawOval(box, paint)
        if (ring.percent != null && filled > 0) {
            paint.color = arc(ring.level, dark)
            canvas.drawArc(box, -90f, 3.6f * filled.coerceIn(.5f, 100f), false, paint)
        }
        paint.style = Paint.Style.FILL
        if (figure == null) {
            paint.color = state(ring.state, dark)
            canvas.drawCircle(box.centerX(), box.centerY(), 8.5f * unit, paint)
        } else {
            paint.color = if (dark) DETAIL else 0xB3000000.toInt()
            paint.textAlign = Paint.Align.CENTER
            paint.textSize = 12.5f * unit
            paint.typeface = font
            canvas.drawText(figure, box.centerX(), box.centerY() - (paint.ascent() + paint.descent()) / 2, paint)
        }
    }

    /** Up to three rings side by side, as in the closed island. */
    fun strip(context: Context, rings: List<Ring>, size: Int, dark: Boolean): Bitmap {
        val each = size * context.resources.displayMetrics.density
        val gap = each * 5 / 18
        val shown = rings.take(3)
        return bitmap(shown.size * each + (shown.size - 1) * gap, each) { canvas -> shown.forEachIndexed { i, ring -> draw(canvas, i * (each + gap), 0f, each, ring, dark = dark) } }
    }

    /** One ring with its figure, as in the rows of the open island. */
    fun figure(context: Context, ring: Ring, size: Int, dark: Boolean): Bitmap {
        val each = size * context.resources.displayMetrics.density
        return bitmap(each, each) { draw(it, 0f, 0f, each, ring, ring.percent?.toString() ?: "", dark = dark) }
    }

    /** A square picture of up to four rings; phones cut other shapes. */
    fun picture(context: Context, rings: List<Ring>, dark: Boolean): Icon {
        val side = 48 * context.resources.displayMetrics.density
        val shown = rings.take(4)
        val columns = if (shown.size == 1) 1 else 2
        val lines = (shown.size + columns - 1) / columns
        val gap = side * .08f
        val each = if (columns == 1) side * .92f else (side - gap) / 2
        return Icon.createWithBitmap(bitmap(side, side) { canvas ->
            shown.forEachIndexed { index, ring ->
                val line = index / columns
                val inLine = (shown.size - line * columns).coerceAtMost(columns)
                val left = (side - inLine * each - (inLine - 1) * gap) / 2 + (index % columns) * (each + gap)
                val top = (side - lines * each - (lines - 1) * gap) / 2 + line * (each + gap)
                draw(canvas, left, top, each, ring, dark = dark)
            }
        })
    }

    private fun bitmap(width: Float, height: Float, draw: (Canvas) -> Unit): Bitmap =
        Bitmap.createBitmap(width.toInt().coerceAtLeast(1), height.toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888).also { draw(Canvas(it)) }
}
