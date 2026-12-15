package com.evsiu.cinema.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import com.evsiu.cinema.core.LiveRetry

/**
 * A live play's load errors: rides over a server restart (nothing answers, or the proxy says 502/504) for about a minute, ends a
 * refusal (401/403) at once, and leaves everything else as Media3 had it. The rule is core/Recovery.kt [LiveRetry] (tested there).
 */
@OptIn(UnstableApi::class)
class LiveLoadErrors : DefaultLoadErrorHandlingPolicy() {
    override fun getMinimumLoadableRetryCount(dataType: Int): Int = LiveRetry.MAX_ERRORS

    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val e = info.exception
        val status = (e as? HttpDataSource.InvalidResponseCodeException)?.responseCode
        val noServer = status == null && e is HttpDataSource.HttpDataSourceException && e.type == HttpDataSource.HttpDataSourceException.TYPE_OPEN
        val base = super.getRetryDelayMsFor(info)
        val d = LiveRetry.delayMs(info.errorCount, status, noServer, if (base == C.TIME_UNSET) LiveRetry.NO_RETRY else base)
        return if (d == LiveRetry.NO_RETRY) C.TIME_UNSET else d
    }
}
