package com.evsiu.cinema.core

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Where one thumbnail sits: which sprite sheet (0-based), and its pixel box inside that sheet. */
data class TrickTile(val sheet: Int, val col: Int, val row: Int, val left: Int, val top: Int, val width: Int, val height: Int)

/**
 * Jellyfin trickplay: sprite sheets of `tileCols × tileRows` thumbnails of `width × height` px, one thumbnail every
 * `intervalSec`. Same maths as shared/resume.ts `trickplayTile`, plus the pixel box (the web page crops with CSS).
 */
data class TrickplaySpec(
    /** absolute URL with `{index}` standing for the sheet number */
    val urlTemplate: String,
    val width: Int,
    val height: Int,
    val tileCols: Int,
    val tileRows: Int,
    val intervalSec: Double,
    val count: Int,
) {
    val perSheet: Int get() = tileCols * tileRows
    val sheetCount: Int get() = (count + perSheet - 1) / perSheet

    fun sheetUrl(sheet: Int): String = urlTemplate.replace("{index}", sheet.toString())

    fun tile(positionSec: Double): TrickTile {
        val idx = max(0, min(count - 1, floor(positionSec / intervalSec).toInt()))
        val within = idx % perSheet
        val col = within % tileCols
        val row = within / tileCols
        return TrickTile(idx / perSheet, col, row, col * width, row * height, width, height)
    }

    companion object {
        fun parse(o: Map<String, Any?>?): TrickplaySpec? {
            if (o == null) return null
            // URL() percent-encodes braces; accept the template either way
            val tpl = o.str("urlTemplate")?.replace("%7Bindex%7D", "{index}", ignoreCase = true) ?: return null
            if (!(tpl.startsWith("http://") || tpl.startsWith("https://")) || !tpl.contains("{index}")) return null
            val w = o.num("width")?.toInt() ?: return null
            val h = o.num("height")?.toInt() ?: return null
            val cols = o.num("tileCols")?.toInt() ?: return null
            val rows = o.num("tileRows")?.toInt() ?: return null
            val every = o.num("intervalSec") ?: return null
            val n = o.num("count")?.toInt() ?: return null
            if (w <= 0 || h <= 0 || cols <= 0 || rows <= 0 || every <= 0.0 || n <= 0) return null
            return TrickplaySpec(tpl, w, h, cols, rows, every, n)
        }
    }
}

object Chapters {
    /** the chapter the position is in (chapters sorted by start), or null before the first */
    fun at(chapters: List<ChapterSpec>, positionSec: Double): ChapterSpec? = chapters.lastOrNull { it.startSec <= positionSec }

    /** start of the next chapter after the position (null in the last) */
    fun nextStart(chapters: List<ChapterSpec>, positionSec: Double): Double? = chapters.firstOrNull { it.startSec > positionSec + 0.5 }?.startSec

    /** start of the chapter to go back to: the current one if more than 3 s into it, else the one before; null = start of the file */
    fun previousStart(chapters: List<ChapterSpec>, positionSec: Double): Double? {
        val cur = chapters.lastOrNull { it.startSec <= positionSec } ?: return null
        if (positionSec - cur.startSec > 3.0) return cur.startSec
        return chapters.lastOrNull { it.startSec < cur.startSec }?.startSec
    }
}
