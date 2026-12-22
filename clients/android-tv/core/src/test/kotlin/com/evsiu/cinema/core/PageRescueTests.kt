package com.evsiu.cinema.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PageRescueTests {
    private val base = "http://192.168.1.10:8473"

    @Test
    fun onlyAnEmptyOrSilentPageIsReloaded() {
        assertEquals(PageRescue.FINE, PageRescue.verdict("1"))
        assertEquals(PageRescue.EMPTY, PageRescue.verdict("0"))
        assertEquals(PageRescue.SILENT, PageRescue.verdict(null))
        // the check itself was refused in a page that works (the Zidoo reloaded it after every film)
        assertEquals(PageRescue.UNKNOWN, PageRescue.verdict("null"))
        assertEquals(PageRescue.UNKNOWN, PageRescue.verdict(""))
    }

    @Test
    fun aRescueOpensThePageThatWasOpen() {
        assertEquals("/title/movie/tmdb-movie-1", PageRescue.path(base, "$base/title/movie/tmdb-movie-1"))
        assertEquals("/browse?g=28&s=new", PageRescue.path(base, "$base/browse?layout=tv&g=28&s=new"))
        assertEquals("/", PageRescue.path(base, "$base/?layout=tv"))
    }

    @Test
    fun neverAPlayPageOrAnotherSite() {
        assertNull(PageRescue.path(base, "$base/play/tmdb-movie-1?restart=1"))
        assertNull(PageRescue.path(base, "http://example.com/title"))
        assertNull(PageRescue.path(base, null))
    }
}
