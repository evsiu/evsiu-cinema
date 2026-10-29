package com.evsiu.cinema.core

/**
 * First run: which evsiu Media server the TV uses. Same rules as the Tizen package (web/src/app/ServerSetup.tsx
 * `checkServer`): the BFF must answer `/api/config` in live mode, and an address that reaches it through the
 * Cloudflare tunnel (`via: "tunnel"` or `streaming: false`) is refused, because video must not stream through the
 * tunnel (home upload + Cloudflare's terms). At home use the LAN address or split-horizon media.evsiu.com; away, Tailscale.
 */
object ServerCheck {
    sealed class Result {
        data class Ok(val base: String, val serverName: String, val version: String) : Result()
        data class Refused(val message: String) : Result()
    }

    /**
     * "192.168.1.20:8095" → "http://192.168.1.20:8095"; "media.evsiu.com" → "https://media.evsiu.com";
     * trailing slashes and paths are dropped (the web app lives at the root). Returns null when it can't be an address.
     */
    fun normalize(input: String): String? {
        var s = input.trim()
        if (s.isEmpty()) return null
        if (s.contains(' ')) return null
        val hasScheme = s.startsWith("http://", ignoreCase = true) || s.startsWith("https://", ignoreCase = true)
        if (!hasScheme) {
            val hostPart = s.substringBefore('/').substringBefore(':')
            // bare IPs, .local/.lan names and single-label hosts are on the LAN and served over plain HTTP (:8095);
            // a dotted public-looking name is most likely the NPM-fronted HTTPS name
            val lan = isIpv4(hostPart) || hostPart.endsWith(".local") || hostPart.endsWith(".lan") || hostPart.endsWith(".home.arpa") || !hostPart.contains('.')
            s = (if (lan) "http://" else "https://") + s
        }
        var scheme = s.substringBefore("://").lowercase()
        val rest = s.substringAfter("://")
        val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#')
        if (authority.isEmpty() || authority.contains('@')) return null
        val host = authority.substringBefore(':')
        val port = if (authority.contains(':')) authority.substringAfter(':') else ""
        if (host.isEmpty() || !host.all { it.isLetterOrDigit() || it == '.' || it == '-' }) return null
        if (port.isNotEmpty() && (port.toIntOrNull() == null || port.toInt() !in 1..65535)) return null
        // the public name is always HTTPS (NPM answers plain HTTP with a 301 that HttpURLConnection won't follow across schemes)
        if (host.lowercase().endsWith(".evsiu.com") && port.isEmpty()) scheme = "https"
        return "$scheme://${host.lowercase()}${if (port.isNotEmpty()) ":$port" else ""}"
    }

    fun isIpv4(h: String): Boolean {
        val p = h.split('.')
        return p.size == 4 && p.all { it.toIntOrNull()?.let { n -> n in 0..255 && it == n.toString() } == true }
    }

    /** private / Tailscale ranges: plain HTTP to these is fine (network_security_config allows cleartext) */
    fun isPrivateHost(h: String): Boolean {
        if (!isIpv4(h)) return h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".ts.net") || !h.contains('.')
        val (a, b) = h.split('.').map { it.toInt() }.let { it[0] to it[1] }
        return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 100 && b in 64..127) || a == 127
    }

    /** Interpret the body of GET <base>/api/config (status already 200). */
    fun interpret(base: String, httpStatus: Int, body: String?): Result {
        if (httpStatus != 200) return Result.Refused("The server answered $httpStatus.")
        val cfg = try {
            Json.parse(body ?: "").obj()
        } catch (_: IllegalArgumentException) {
            null
        } ?: return Result.Refused("That address answered, but not like an evsiu Media server.")
        if (cfg.str("mode") != "live") return Result.Refused("That server runs in demo mode (MODE=mock).")
        if (cfg.str("via") == "tunnel" || cfg.bool("streaming") == false)
            return Result.Refused("This address goes through the Cloudflare tunnel, so video can’t stream. Use the home-network address, e.g. http://192.168.12.90:8473, or https://media.evsiu.com with the AdGuard DNS rewrite.")
        return Result.Ok(base, cfg.str("serverName") ?: "evsiu Media", cfg.str("version") ?: "")
    }

    /** the WebView may only navigate inside the chosen server (the JS bridge is exposed to that origin only) */
    fun sameOrigin(base: String, url: String): Boolean {
        val b = normalize(base) ?: return false
        if (!url.startsWith("http://", true) && !url.startsWith("https://", true)) return false
        val u = normalize(url.substringBefore('#').substringBefore('?')) ?: return false
        return u == b
    }
}
