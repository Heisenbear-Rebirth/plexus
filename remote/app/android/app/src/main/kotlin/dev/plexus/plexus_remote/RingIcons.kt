package dev.plexus.plexus_remote

import android.annotation.SuppressLint
import android.content.Context
import kotlin.math.abs

/** One session as the island shows it: how full its context is, null if unknown; by its thresholds normal, warm or high; and its state. */
class Ring(val percent: Int?, val level: String, val state: String)

/**
 * The status icon: up to three rings side by side, as in the closed island on
 * the computer. Every look is a resource of its own, made by the drawRings task
 * in build.gradle.kts, because some systems (HyperOS among them) show the app's
 * own icon instead of one that was drawn while running. The more rings, the
 * smaller they are, and the fewer steps they are drawn in.
 */
object RingIcons {
    // The same as LOOKS in build.gradle.kts.
    private val ONE = mapOf("normal" to (0..100 step 5).toList(), "warm" to (30..100 step 5).toList(), "high" to (50..100 step 5).toList())
    private val TWO = mapOf("normal" to listOf(0, 25, 50, 75), "warm" to listOf(40, 65, 90), "high" to listOf(70, 95))
    private val THREE = mapOf("normal" to listOf(30), "warm" to listOf(60), "high" to listOf(90))

    @SuppressLint("DiscouragedApi")
    fun of(context: Context, rings: List<Ring>): Int {
        if (rings.isEmpty()) return R.drawable.ic_notice
        val steps = when (rings.size) { 1 -> ONE; 2 -> TWO; else -> THREE }
        val name = "ic_rings" + rings.take(3).joinToString("") { ring ->
            val level = if (ring.level in steps) ring.level else "normal"
            val state = when (ring.state) { "attention" -> "a"; "maintaining" -> "m"; "idle" -> "i"; else -> "r" }
            // Two and three rings are of sessions at work or waiting for the user only.
            "_" + (if (rings.size > 1 && state == "i") "r" else state) + level.first() + steps.getValue(level).minBy { abs(it - (ring.percent ?: 0)) }
        }
        return context.resources.getIdentifier(name, "drawable", context.packageName).takeIf { it != 0 } ?: R.drawable.ic_notice
    }
}
