package dev.plexus.plexus_remote

/** Made by tool/ring_icons.py: named one by one, so that none is taken for unused and left out. */
object RingIcons {
    private val ICONS = arrayOf(
        intArrayOf(R.drawable.ic_ring_working_0, R.drawable.ic_ring_working_5, R.drawable.ic_ring_working_10, R.drawable.ic_ring_working_15, R.drawable.ic_ring_working_20, R.drawable.ic_ring_working_25, R.drawable.ic_ring_working_30, R.drawable.ic_ring_working_35, R.drawable.ic_ring_working_40, R.drawable.ic_ring_working_45, R.drawable.ic_ring_working_50, R.drawable.ic_ring_working_55, R.drawable.ic_ring_working_60, R.drawable.ic_ring_working_65, R.drawable.ic_ring_working_70, R.drawable.ic_ring_working_75, R.drawable.ic_ring_working_80, R.drawable.ic_ring_working_85, R.drawable.ic_ring_working_90, R.drawable.ic_ring_working_95, R.drawable.ic_ring_working_100),
        intArrayOf(R.drawable.ic_ring_attention_0, R.drawable.ic_ring_attention_5, R.drawable.ic_ring_attention_10, R.drawable.ic_ring_attention_15, R.drawable.ic_ring_attention_20, R.drawable.ic_ring_attention_25, R.drawable.ic_ring_attention_30, R.drawable.ic_ring_attention_35, R.drawable.ic_ring_attention_40, R.drawable.ic_ring_attention_45, R.drawable.ic_ring_attention_50, R.drawable.ic_ring_attention_55, R.drawable.ic_ring_attention_60, R.drawable.ic_ring_attention_65, R.drawable.ic_ring_attention_70, R.drawable.ic_ring_attention_75, R.drawable.ic_ring_attention_80, R.drawable.ic_ring_attention_85, R.drawable.ic_ring_attention_90, R.drawable.ic_ring_attention_95, R.drawable.ic_ring_attention_100),
    )

    /** The ring for a context that is `percent` full, in steps of five. */
    fun of(percent: Int, attention: Boolean) = ICONS[if (attention) 1 else 0][((percent + 2) / 5).coerceIn(0, 20)]
}
