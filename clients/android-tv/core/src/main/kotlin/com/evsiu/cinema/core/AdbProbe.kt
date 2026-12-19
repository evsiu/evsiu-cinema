package com.evsiu.cinema.core

/**
 * Does the box's own debugging service (adbd, TCP 5555) answer on the box itself? The Zidoo Z9X 8K accepts the TCP
 * connection from the network but never answers (19 Dec 2026); asked from 127.0.0.1 by our own app, it may. Only on
 * Edison's Zidoo, only a hello (the ADB CNXN packet) and reading the reply's first 4 bytes: nothing is run or changed.
 * Shown in diagnostics and switchable (Settings > About > Debugging check).
 */
object AdbProbe {
    private const val A_CNXN = 0x4e584e43
    private const val VERSION = 0x01000001
    private const val MAX_DATA = 256 * 1024

    /** the ADB hello: 24-byte little-endian header + "host::\u0000" */
    fun hello(): ByteArray {
        val payload = "host::\u0000".toByteArray(Charsets.US_ASCII)
        val sum = payload.sumOf { it.toInt() and 0xff }
        val header = intArrayOf(A_CNXN, VERSION, MAX_DATA, payload.size, sum, A_CNXN.inv())
        val out = ByteArray(24 + payload.size)
        header.forEachIndexed { i, v -> for (b in 0 until 4) out[i * 4 + b] = (v ushr (8 * b)).toByte() }
        payload.copyInto(out, 24)
        return out
    }

    /**
     * @param connected the TCP connection opened
     * @param reply the first bytes that came back (null = nothing within the wait)
     * @return "closed" (nothing listens), "silent" (listens, never answers: the network symptom), "AUTH" (answers, wants
     *         this app's key accepted on screen), "CNXN" (answers and lets us in), "OPEN"/"other"
     */
    fun describe(connected: Boolean, reply: ByteArray?): String = when {
        !connected -> "closed"
        reply == null || reply.size < 4 -> "silent"
        else -> String(reply, 0, 4, Charsets.US_ASCII).takeIf { it in setOf("AUTH", "CNXN", "OPEN", "CLSE") } ?: "other"
    }
}
