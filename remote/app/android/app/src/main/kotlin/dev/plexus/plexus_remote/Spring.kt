package dev.plexus.plexus_remote

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Apple's spring, as on the computer (public/spring.mjs): a perceptual duration
 * and a bounce. A new target keeps the value and its speed, so a motion can be
 * interrupted and turns around without a seam.
 */
class Spring(var value: Float, private val precision: Float) {
    var target = value
    var velocity = 0f
    private var w0 = 2 * PI / .5
    private var damping = 1.0

    fun to(target: Float, duration: Float, bounce: Float = 0f) {
        this.target = target
        w0 = 2 * PI / duration
        damping = 1.0 - bounce
    }

    fun jump(value: Float) {
        this.value = value
        target = value
        velocity = 0f
    }

    /** One frame on; whether it still moves. */
    fun step(seconds: Float): Boolean {
        if (abs(value - target) < precision && abs(velocity) < precision * 5) {
            jump(target)
            return false
        }
        val offset = (value - target).toDouble()
        val t = seconds.toDouble()
        if (damping < .9999) {
            val wd = w0 * sqrt(1 - damping * damping)
            val b = (velocity + damping * w0 * offset) / wd
            val decay = exp(-damping * w0 * t)
            val cos = cos(wd * t)
            val sin = sin(wd * t)
            value = (target + decay * (offset * cos + b * sin)).toFloat()
            velocity = (decay * ((b * wd - damping * w0 * offset) * cos - (offset * wd + damping * w0 * b) * sin)).toFloat()
        } else {
            val b = velocity + w0 * offset
            val decay = exp(-w0 * t)
            value = (target + (offset + b * t) * decay).toFloat()
            velocity = ((b - w0 * (offset + b * t)) * decay).toFloat()
        }
        return true
    }
}
