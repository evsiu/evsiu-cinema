package com.evsiu.home

import android.animation.ObjectAnimator
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Typeface
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.evsiu.cinema.core.home.AppEntry
import com.evsiu.cinema.core.home.Badges
import com.evsiu.cinema.core.home.Dock
import com.evsiu.cinema.core.home.Shelf
import com.evsiu.cinema.core.home.ShelfItem
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * The box's home screen (Home app), built the tvOS way for Edison's Zidoo (thread "Set up the Zidoo Z9X 8K right", 20 Dec 2026):
 *
 * - Full-bleed artwork fills the screen behind everything (the Top Shelf). With evsiu Media focused it shows Continue watching,
 *   then the Home page's featured titles, with Resume / More info; any other app focused shows that app's own banner, frosted.
 * - Apps sit in rows of five wide rounded tiles (320×192 on a 1920×1080 grid, 40 apart, 80 from the edges). The first row rests
 *   on a clear glass shelf (Glass.kt). Focus = grow + lift + tilt + sheen, never a border; only the focused app shows its name.
 * - Up from the first row opens the Top Shelf full screen (the row slides away; Left / Right at the ends of the buttons change
 *   the title). Down past the first row scrolls the grid up over dimmed art.
 * - Hold OK on a tile to move it (Left / Right / Up / Down, OK or Back to finish). Menu opens the Control Center (ControlPanel.kt).
 * - No clock on the home screen itself (tvOS has none); the time is in the Control Center.
 *
 * Pictures come only from the app's own server; nothing else is fetched. Nothing animates while idle except the shelf's slow
 * change every [ADVANCE_MS], which pauses while the remote is in use.
 */
class HomeActivity : TvActivity() {
    private lateinit var prefs: HomePrefs
    private lateinit var media: MediaLink
    @Volatile private var server: String? = null
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "evsiu-home").also { it.isDaemon = true } }
    private var images: HomeImages? = null
    private val backdrop = Backdrop()

    private var u = 1f // px per tvOS point (1920 wide)
    private lateinit var root: FrameLayout
    private lateinit var artA: ImageView
    private lateinit var artB: ImageView
    private var artFront = true
    private lateinit var dim: View
    private lateinit var shelfBox: LinearLayout
    private lateinit var caption: TextView
    private lateinit var logo: ImageView
    private lateinit var title: TextView
    private lateinit var meta: TextView
    private lateinit var badges: LinearLayout
    private lateinit var primary: TextView
    private lateinit var secondary: TextView
    private lateinit var dots: LinearLayout
    private lateinit var grid: FrameLayout
    private lateinit var dockGlass: GlassView
    private lateinit var label: TextView
    private lateinit var updateNote: TextView
    private val updateSeen: (HomeUpdate.State) -> Unit = { st -> updateNote.animate().alpha(if (st is HomeUpdate.State.Available) 1f else 0f).setDuration(400).start() }
    private var panel: ControlPanel? = null

    private var apps: List<AppEntry> = emptyList()
    private val tiles = ArrayList<AppTile>()
    private var items: List<ShelfItem> = emptyList()
    private var index = 0
    private var focusedApp: AppEntry? = null
    private var row = 0
    private var fullShelf = false
    private var moving: AppTile? = null
    private var wiggle: ObjectAnimator? = null
    private var lastKey = 0L
    private val spring = PathInterpolator(0.25f, 1.1f, 0.4f, 1f)

    private val advance = object : Runnable {
        override fun run() {
            val idle = System.currentTimeMillis() - lastKey > ADVANCE_MS
            if (idle && items.size > 1 && showingEvsiu() && row == 0 && moving == null && panel == null) show((index + 1) % items.size, 900)
            main.postDelayed(this, ADVANCE_MS)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = HomePrefs(this)
        media = MediaLink(this)
        // diagnostics to evsiu Media's server (DiagSender.kt): crashes, freezes with the main thread's stack, frame times
        val link = MediaLink(applicationContext)
        DiagSender.start(applicationContext) { link.config()?.let { c -> c.server?.let { it to c.session } } }
        DiagSender.screen = "home"
        u = resources.displayMetrics.widthPixels / 1920f
        images = HomeImages({ url -> allowed(url) }, resources.displayMetrics.widthPixels.coerceAtMost(MAX_ART_W))
        build()
        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        HomeUpdate.resumed(this)
        HomeUpdate.listen(updateSeen)
        loadApps()
        loadShelf()
        main.removeCallbacks(advance)
        main.postDelayed(advance, ADVANCE_MS)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // never a screen the remote cannot move on: something is always focused
        if (hasFocus && currentFocus == null && panel == null) tiles.getOrNull(lastFocusIndex)?.requestFocus() ?: tiles.firstOrNull()?.requestFocus()
    }

    override fun onPause() {
        DiagSender.flushFrames()
        HomeUpdate.unlisten(updateSeen)
        main.removeCallbacks(advance)
        endMove()
        super.onPause()
    }

    override fun onDestroy() {
        images?.close()
        io.shutdownNow()
        super.onDestroy()
    }

    /** Home pressed while already home: back to the first app (tvOS does the same) */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        closePanel()
        endMove()
        tiles.firstOrNull()?.requestFocus()
    }

    // ---------------------------------------------------------------------------------------------------------------- layout

    private fun pt(v: Float) = v * u
    private fun pti(v: Float) = (v * u).toInt()

    private fun medium(): Typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    private fun display(): Typeface =
        if (Build.VERSION.SDK_INT >= 26) try { resources.getFont(R.font.inter_semibold) } catch (_: Exception) { medium() } else medium()

    private fun text(sizePt: Float, color: Int, face: Typeface = medium()) = TextView(this).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_PX, pt(sizePt))
        setTextColor(color)
        typeface = face
        includeFontPadding = false
    }

    private fun build() {
        root = FrameLayout(this).apply { setBackgroundColor(0xFF000000.toInt()) }
        artA = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
        artB = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP; alpha = 0f }
        root.addView(artA, FrameLayout.LayoutParams(-1, -1))
        root.addView(artB, FrameLayout.LayoutParams(-1, -1))
        // scrims: a soft dark from the left (for the shelf text) and from the bottom (for the app row)
        root.addView(View(this).apply {
            background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, intArrayOf(0xB3000000.toInt(), 0x4D000000, 0x00000000))
        }, FrameLayout.LayoutParams(pti(1150f), -1))
        root.addView(View(this).apply {
            background = GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, intArrayOf(0xCC000000.toInt(), 0x59000000, 0x00000000))
        }, FrameLayout.LayoutParams(-1, pti(620f), Gravity.BOTTOM))
        dim = View(this).apply { setBackgroundColor(0xFF000000.toInt()); alpha = 0f }
        root.addView(dim, FrameLayout.LayoutParams(-1, -1))

        // the Top Shelf text: caption, logo (or title), facts, badges, buttons, page dots
        shelfBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        caption = text(25f, 0xB3FFFFFF.toInt())
        logo = ImageView(this).apply { scaleType = ImageView.ScaleType.FIT_START; adjustViewBounds = true; maxHeight = pti(170f); maxWidth = pti(640f) }
        title = text(76f, 0xFFFFFFFF.toInt(), display()).apply { maxLines = 2; maxWidth = pti(900f) }
        meta = text(27f, 0xD9FFFFFF.toInt())
        badges = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        primary = pill("Resume")
        secondary = pill("More info")
        val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        buttons.addView(primary, LinearLayout.LayoutParams(-2, pti(66f)))
        buttons.addView(secondary, LinearLayout.LayoutParams(-2, pti(66f)).apply { leftMargin = pti(24f) })
        dots = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        shelfBox.addView(caption, LinearLayout.LayoutParams(-2, -2).apply { bottomMargin = pti(16f) })
        shelfBox.addView(logo, LinearLayout.LayoutParams(-2, -2))
        shelfBox.addView(title, LinearLayout.LayoutParams(-2, -2))
        shelfBox.addView(meta, LinearLayout.LayoutParams(-2, -2).apply { topMargin = pti(22f) })
        shelfBox.addView(badges, LinearLayout.LayoutParams(-2, -2).apply { topMargin = pti(14f) })
        shelfBox.addView(buttons, LinearLayout.LayoutParams(-2, -2).apply { topMargin = pti(30f) })
        shelfBox.addView(dots, LinearLayout.LayoutParams(-2, -2).apply { topMargin = pti(26f) })
        root.addView(shelfBox, FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.START).apply {
            leftMargin = pti(80f); bottomMargin = pti(1080f - ROW_TOP + 56f)
        })

        primary.id = View.generateViewId()
        secondary.id = View.generateViewId()
        primary.nextFocusDownId = View.NO_ID
        primary.setOnClickListener { items.getOrNull(index)?.let { open(it, play = true) } }
        secondary.setOnClickListener { items.getOrNull(index)?.let { open(it, play = false) } }
        val pillFocus = View.OnFocusChangeListener { _, has -> if (has) enterFullShelf() }
        primary.onFocusChangeListener = pillFocus
        secondary.onFocusChangeListener = pillFocus

        // the app grid; its first row sits on the glass shelf
        grid = FrameLayout(this).apply { clipChildren = false; clipToPadding = false }
        dockGlass = GlassView(this, backdrop, pt(44f))
        grid.addView(dockGlass, FrameLayout.LayoutParams(pti(1820f), pti(ICON_H + 64f)).apply { leftMargin = pti(50f); topMargin = pti(-32f) })
        root.addView(grid, FrameLayout.LayoutParams(-1, pti(4000f)).apply { topMargin = pti(ROW_TOP) })
        root.clipChildren = false
        label = text(27f, 0xFFFFFFFF.toInt()).apply { alpha = 0f; setShadowLayer(pt(8f), 0f, pt(2f), 0x99000000.toInt()) }
        grid.addView(label, FrameLayout.LayoutParams(-2, -2))
        // a quiet note when evsiu Home has an update waiting (HomeUpdate.kt); the Control Center installs it
        updateNote = text(22f, 0xFFFFFFFF.toInt()).apply {
            text = "Update ready  ·  press Menu"
            setPadding(pti(22f), pti(10f), pti(22f), pti(10f))
            background = GradientDrawable().apply { cornerRadius = pt(24f); setColor(0x40FFFFFF); setStroke(maxOf(1, pti(1.5f)), 0x4DFFFFFF) }
            alpha = 0f
        }
        root.addView(updateNote, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END).apply { topMargin = pti(50f); rightMargin = pti(80f) })
        showShelfText(null)
    }

    private fun pill(t: String) = text(29f, 0xFFFFFFFF.toInt()).apply {
        text = t
        gravity = Gravity.CENTER
        setPadding(pti(40f), 0, pti(40f), 0)
        isFocusable = true
        val idle = GradientDrawable().apply { cornerRadius = pt(33f); setColor(0x33FFFFFF); setStroke(maxOf(1, pti(1.5f)), 0x4DFFFFFF) }
        val lit = GradientDrawable().apply { cornerRadius = pt(33f); setColor(0xFFFFFFFF.toInt()) }
        background = idle
        // tvOS: the focused button turns opaque white with black text and grows a little
        addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> pivotX = width / 2f; pivotY = height / 2f }
        viewTreeObserver.addOnGlobalFocusChangeListener { _, _ ->
            val f = isFocused
            background = if (f) lit else idle
            setTextColor(if (f) 0xFF000000.toInt() else 0xFFFFFFFF.toInt())
            animate().scaleX(if (f) 1.08f else 1f).scaleY(if (f) 1.08f else 1f).setDuration(220).setInterpolator(spring).start()
        }
    }

    // ---------------------------------------------------------------------------------------------------------------- apps

    @Volatile private var appsLoading = false

    /** the installed apps and their banners, read off the main thread (a box with many apps took long enough to freeze the screen) */
    private fun loadApps() {
        if (appsLoading) return
        appsLoading = true
        io.execute {
            val t0 = android.os.SystemClock.uptimeMillis()
            val list = try { readApps() } catch (e: Exception) { DiagSender.send(com.evsiu.cinema.core.Diag.KIND_NOTE, mapOf("where" to "loadApps", "error" to e.toString())); null }
            val art = list?.associate { a -> a.pkg to artFor(a.pkg) }
            val ms = android.os.SystemClock.uptimeMillis() - t0
            main.post {
                appsLoading = false
                if (isFinishing || list == null || art == null) return@post
                if (ms > 1500) DiagSender.send(com.evsiu.cinema.core.Diag.KIND_NOTE, mapOf("where" to "loadApps", "ms" to ms, "apps" to list.size))
                if (list == apps && tiles.isNotEmpty()) return@post
                apps = list
                buildTiles(art)
            }
        }
    }

    /** an app's own TV banner, else its icon */
    private fun artFor(pkg: String): Pair<Drawable?, Drawable?> {
        val pm = packageManager
        val banner = try { pm.getApplicationBanner(pkg) } catch (_: Exception) { null }
            ?: try { pm.getLeanbackLaunchIntentForPackage(pkg)?.let { pm.getActivityBanner(it) } } catch (_: Exception) { null }
        val icon = if (banner == null) try { pm.getApplicationIcon(pkg) } catch (_: Exception) { null } else null
        return banner to icon
    }

    private fun readApps(): List<AppEntry> {
        val pm = packageManager
        val found = LinkedHashMap<String, AppEntry>()
        for (cat in listOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)) {
            val q = Intent(Intent.ACTION_MAIN).addCategory(cat)
            val list = try { pm.queryIntentActivities(q, 0) } catch (_: Exception) { emptyList() }
            for (ri in list) {
                val pkg = ri.activityInfo?.packageName ?: continue
                if (found.containsKey(pkg)) continue
                found[pkg] = AppEntry(pkg, ri.loadLabel(pm).toString())
            }
        }
        // other home screens (the Zidoo's own) as tiles too, so the box's original home is always one press away
        val homes = try { pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0) } catch (_: Exception) { emptyList() }
        for (ri in homes) {
            val pkg = ri.activityInfo?.packageName ?: continue
            if (isEvsiu(pkg) || pkg == packageName || found.containsKey(pkg) || pkg == "com.android.settings" || pkg == "com.android.tv.settings") continue
            found[pkg] = AppEntry(pkg, ri.loadLabel(pm).toString())
        }
        return Dock.arrange(found.values.toList(), prefs.order)
    }

    private fun buildTiles(art: Map<String, Pair<Drawable?, Drawable?>>) {
        val had = (currentFocus as? AppTile)?.app?.pkg
        tiles.forEach { grid.removeView(it) }
        tiles.clear()
        for ((i, a) in apps.withIndex()) {
            val (banner, icon) = art[a.pkg] ?: (null to null)
            val t = AppTile(this, a, banner, icon, pt(22f))
            t.id = View.generateViewId()
            t.setOnClickListener { if (moving == t) endMove() else launch(a) }
            t.setOnLongClickListener { startMove(t); true }
            t.onFocusChangeListener = View.OnFocusChangeListener { v, has -> tileFocus(v as AppTile, has) }
            grid.addView(t, i.coerceAtMost(grid.childCount), FrameLayout.LayoutParams(pti(ICON_W), pti(ICON_H)))
            tiles += t
        }
        place(animated = false)
        label.bringToFront()
        (tiles.firstOrNull { it.app.pkg == had } ?: tiles.firstOrNull())?.requestFocus()
    }

    /** puts every tile in its grid cell (5 per row) */
    private fun place(animated: Boolean) {
        for ((i, t) in tiles.withIndex()) {
            val x = pt(80f + (i % Dock.SIZE) * (ICON_W + GAP))
            val y = pt((i / Dock.SIZE) * (ICON_H + ROW_GAP))
            if (animated) t.animate().x(x).y(y).setDuration(260).setInterpolator(spring).start() else { t.x = x; t.y = y }
            t.nextFocusUpId = if (i < Dock.SIZE) primary.id else View.NO_ID
        }
    }

    private var lastFocusIndex = 0

    private fun tileFocus(t: AppTile, has: Boolean) {
        val i = tiles.indexOf(t)
        if (!has) { t.focusChanged(false, 0); return }
        val dir = when {
            i == lastFocusIndex + 1 -> -1
            i == lastFocusIndex - 1 -> 1
            else -> 0
        }
        lastFocusIndex = i
        t.focusChanged(true, dir)
        if (fullShelf) leaveFullShelf()
        val r = i / Dock.SIZE
        if (r != row) scrollTo(r)
        // the name under the focused tile only
        label.text = t.app.label
        label.measure(0, 0)
        label.x = t.x + pt(ICON_W) / 2 - label.measuredWidth / 2f
        label.y = t.y + pt(ICON_H) * 1.09f + pt(18f)
        label.animate().alpha(1f).setDuration(180).start()
        if (focusedApp?.pkg != t.app.pkg) {
            focusedApp = t.app
            if (isEvsiu(t.app.pkg)) show(index.coerceAtMost((items.size - 1).coerceAtLeast(0)), 500) else showApp(t)
        }
    }

    private fun scrollTo(r: Int) {
        row = r
        val shift = -pt(r * (ICON_H + ROW_GAP)) - (if (r > 0) pt(ROW_TOP - 200f) else 0f)
        grid.animate().translationY(shift).setDuration(380).setInterpolator(spring).start()
        shelfBox.animate().alpha(if (r == 0) 1f else 0f).setDuration(260).start()
        dim.animate().alpha(if (r == 0) 0f else 0.55f).setDuration(380).start()
        dockGlass.animate().alpha(if (r == 0) 1f else 0f).setDuration(260).start()
    }

    private fun launch(a: AppEntry) {
        val pm = packageManager
        val i = pm.getLeanbackLaunchIntentForPackage(a.pkg) ?: pm.getLaunchIntentForPackage(a.pkg)
            ?: Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(a.pkg).takeIf { it.resolveActivity(pm) != null }
            ?: return
        try { startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) { }
    }

    // ---------------------------------------------------------------------------------------------------------------- move mode

    private fun startMove(t: AppTile) {
        endMove()
        moving = t
        wiggle = ObjectAnimator.ofFloat(t, View.ROTATION, -1.2f, 1.2f).apply {
            duration = 140; repeatMode = android.animation.ValueAnimator.REVERSE; repeatCount = android.animation.ValueAnimator.INFINITE; start()
        }
    }

    private fun endMove() {
        wiggle?.cancel(); wiggle = null
        moving?.rotation = 0f
        if (moving != null) prefs.order = apps.map { it.pkg }
        moving = null
    }

    private fun moveBy(step: Int): Boolean {
        val t = moving ?: return false
        val from = tiles.indexOf(t)
        val to = (from + step).coerceIn(0, tiles.size - 1)
        if (to == from) return true
        val order = Dock.move(apps, from, to)
        apps = order.mapNotNull { p -> apps.firstOrNull { it.pkg == p } }
        tiles.removeAt(from); tiles.add(to, t)
        lastFocusIndex = to
        place(animated = true)
        val r = to / Dock.SIZE
        if (r != row) scrollTo(r)
        label.animate().alpha(0f).setDuration(120).start()
        return true
    }

    // ---------------------------------------------------------------------------------------------------------------- shelf

    private fun isEvsiu(pkg: String) = pkg.startsWith("com.evsiu.cinema")
    private fun showingEvsiu() = focusedApp?.let { isEvsiu(it.pkg) } ?: true

    private fun allowed(url: String): Boolean {
        val s = server ?: return false
        return url.startsWith("$s/")
    }

    private fun loadShelf() {
        io.execute {
            // evsiu Media's server and signed-in profile (MediaLink); nothing to show until it has been set up
            val cfg = media.config()
            val server = cfg?.server ?: return@execute
            this.server = server
            main.post { if (!isFinishing) HomeUpdate.check(this, server, force = false) } // at most every ~6 h
            val session = cfg.session
            val list = try {
                val c = URL("$server/api/home").openConnection() as HttpURLConnection
                c.connectTimeout = 6000; c.readTimeout = 12000
                c.setRequestProperty("Accept", "application/json")
                if (session != null) c.setRequestProperty("x-evsiu-session", session)
                try {
                    if (c.responseCode != 200) null else Shelf.parse(c.inputStream.bufferedReader().use { it.readText() }, server)
                } finally { c.disconnect() }
            } catch (_: Exception) { null }
            if (list != null) main.post {
                if (isFinishing) return@post
                val keep = items.getOrNull(index)?.id
                items = list
                index = list.indexOfFirst { it.id == keep }.coerceAtLeast(0)
                list.take(3).forEach { images?.load(it.backdrop) { } } // warm the next pictures
                if (showingEvsiu()) show(index, 500)
            }
        }
    }

    /** shows shelf item [i]: the art cross-fades, the glass follows, the text changes */
    private fun show(i: Int, fadeMs: Long) {
        val it = items.getOrNull(i)
        index = i
        if (it == null) { showShelfText(null); return }
        showShelfText(it)
        images?.load(it.backdrop) { b -> if (items.getOrNull(index) == it && showingEvsiu()) setArt(b, fadeMs) }
        items.getOrNull(i + 1)?.let { n -> images?.load(n.backdrop) { } }
    }

    private fun showApp(t: AppTile) {
        showShelfText(null)
        val d = (t.getChildAt(0) as? ImageView)?.drawable
        setArt(d?.let { frostOf(it) }, 450)
    }

    /** an app's banner as a big soft picture (its own art, blurred well past recognition of detail; tvOS shows the app's shelf) */
    private fun frostOf(d: Drawable): Bitmap? = try {
        val b = Bitmap.createBitmap(160, 90, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        d.setBounds(0, 0, 160, 90)
        d.draw(c)
        val px = IntArray(160 * 90)
        b.getPixels(px, 0, 160, 0, 0, 160, 90)
        b.setPixels(com.evsiu.cinema.core.home.StackBlur.blur(px, 160, 90, 8), 0, 160, 0, 0, 160, 90)
        b
    } catch (_: Exception) { null }

    private fun setArt(b: Bitmap?, fadeMs: Long) {
        val front = if (artFront) artA else artB
        val back = if (artFront) artB else artA
        back.setImageDrawable(b?.let { BitmapDrawable(resources, it) })
        back.animate().alpha(1f).setDuration(fadeMs).start()
        front.animate().alpha(0f).setDuration(fadeMs).start()
        artFront = !artFront
        backdrop.set(b, fadeMs)
    }

    private fun showShelfText(it: ShelfItem?) {
        if (it == null) {
            shelfBox.visibility = View.INVISIBLE
            return
        }
        shelfBox.visibility = View.VISIBLE
        caption.text = it.caption
        title.text = it.title
        title.visibility = View.VISIBLE
        logo.visibility = View.GONE
        logo.setImageDrawable(null)
        it.logo?.let { url ->
            images?.load(url) { b ->
                if (b != null && items.getOrNull(index) == it) {
                    logo.setImageBitmap(b); logo.visibility = View.VISIBLE; title.visibility = View.GONE
                }
            }
        }
        val facts = ArrayList<String>()
        it.episodeLine?.let { e -> facts += e }
        it.year?.let { y -> if (it.episodeLine == null) facts += y.toString() }
        (Shelf.left(it.runtimeMin, it.progress) ?: it.runtimeMin?.let { m -> if (m >= 60) "${m / 60} h ${m % 60} min" else "$m min" })?.let { s -> facts += s }
        meta.text = facts.joinToString("  ·  ")
        badges.removeAllViews()
        for (b in Badges.order(it.badges)) {
            badges.addView(text(19f, 0xE6FFFFFF.toInt()).apply {
                text = b
                setPadding(pti(10f), pti(5f), pti(10f), pti(5f))
                background = GradientDrawable().apply { cornerRadius = pt(6f); setStroke(maxOf(1, pti(1.5f)), 0x99FFFFFF.toInt()) }
            }, LinearLayout.LayoutParams(-2, -2).apply { rightMargin = pti(10f) })
        }
        primary.text = if ((it.progress ?: 0.0) > 0.0) "Resume" else "Play"
        dots.removeAllViews()
        if (items.size > 1) for (k in items.indices) {
            dots.addView(View(this).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(if (k == index) 0xFFFFFFFF.toInt() else 0x66FFFFFF) }
            }, LinearLayout.LayoutParams(pti(10f), pti(10f)).apply { rightMargin = pti(12f) })
        }
    }

    private fun enterFullShelf() {
        if (fullShelf) return
        fullShelf = true
        if (focusedApp?.let { isEvsiu(it.pkg) } != true) {
            focusedApp = apps.firstOrNull { isEvsiu(it.pkg) }
            show(index, 400)
        }
        grid.animate().translationY(pt(420f)).alpha(0f).setDuration(420).setInterpolator(spring).start()
        shelfBox.animate().translationY(pt(1080f - ROW_TOP - 40f)).setDuration(420).setInterpolator(spring).start()
    }

    private fun leaveFullShelf() {
        fullShelf = false
        grid.animate().translationY(0f).alpha(1f).setDuration(380).setInterpolator(spring).start()
        shelfBox.animate().translationY(0f).setDuration(380).setInterpolator(spring).start()
    }

    private fun open(it: ShelfItem, play: Boolean) {
        val uri = if (play) "evsiu://play/${it.id}" else "evsiu://title/${it.kind}/${it.id}"
        media.open(uri)
    }

    // ---------------------------------------------------------------------------------------------------------------- keys

    @android.annotation.SuppressLint("GestureBackNavigation") // Back itself goes to TvActivity (OnBackInvokedCallback on API 33+)
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        lastKey = System.currentTimeMillis()
        if (event.action == KeyEvent.ACTION_DOWN) DiagSender.onKey(if (panel != null) "home-control" else if (fullShelf) "home-shelf" else "home")
        val k = event.keyCode
        if (k == KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event) // TvActivity: onBack (predictive back on API 33+)
        if (event.action == KeyEvent.ACTION_DOWN) {
            panel?.let { p -> if (p.key(event)) return true }
            if (moving != null) {
                when (k) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> return moveBy(-1)
                    KeyEvent.KEYCODE_DPAD_RIGHT -> return moveBy(1)
                    KeyEvent.KEYCODE_DPAD_UP -> return moveBy(-Dock.SIZE)
                    KeyEvent.KEYCODE_DPAD_DOWN -> return moveBy(Dock.SIZE)
                }
            }
            if (k == KeyEvent.KEYCODE_MENU || k == KeyEvent.KEYCODE_SETTINGS) { openPanel(); return true }
            if (fullShelf) {
                val f = currentFocus
                if (k == KeyEvent.KEYCODE_DPAD_LEFT && f == primary && items.size > 1) { show((index - 1 + items.size) % items.size, 450); return true }
                if (k == KeyEvent.KEYCODE_DPAD_RIGHT && f == secondary && items.size > 1) { show((index + 1) % items.size, 450); return true }
                if (k == KeyEvent.KEYCODE_DPAD_DOWN) { backToRow(); return true }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    /** Back on Home never leaves the home screen: it closes what is open, else returns to the first row */
    override fun onBack() {
        lastKey = System.currentTimeMillis()
        val p = panel
        when {
            p != null -> p.back()
            moving != null -> endMove()
            fullShelf -> backToRow()
            row > 0 -> tiles.firstOrNull()?.requestFocus()
        }
    }

    private fun backToRow() {
        (tiles.firstOrNull { isEvsiu(it.app.pkg) } ?: tiles.firstOrNull())?.requestFocus()
    }

    // ---------------------------------------------------------------------------------------------------------------- Control Center

    private fun openPanel() {
        if (panel != null) return
        val p = ControlPanel(this, backdrop, u, media, io) { closePanel() }
        panel = p
        root.addView(p.view, FrameLayout.LayoutParams(pti(ControlPanel.WIDTH), -1, Gravity.END).apply {
            topMargin = pti(40f); bottomMargin = pti(40f); rightMargin = pti(40f)
        })
        p.show()
    }

    private fun closePanel() {
        val p = panel ?: return
        panel = null
        p.hide { root.removeView(p.view); (tiles.getOrNull(lastFocusIndex) ?: tiles.firstOrNull())?.requestFocus() }
    }

    companion object {
        const val ADVANCE_MS = 9000L
        const val ICON_W = 320f
        const val ICON_H = 192f
        const val GAP = 40f
        const val ROW_GAP = 90f // the name under a focused tile needs room
        const val ROW_TOP = 790f
        /** artwork is decoded at the screen's width (full quality on a 4K UI), never wider than 4K */
        const val MAX_ART_W = 3840

    }
}
