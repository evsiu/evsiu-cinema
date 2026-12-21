// The app in Apple's simulator, driven by the remote, against the test server (tests/live-fake/run.ts with FAKE_H264=1): the steps a
// person takes, and what the server heard about them (GET /__fake/calls).
import XCTest

final class AppTests: XCTestCase {
    private let server = "http://127.0.0.1:4319"
    private var app: XCUIApplication!
    private var remote: XCUIRemote { .shared }

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        // the first-run address, as typed on the setup screen
        app.launchArguments = ["-server", server]
        app.launch()
    }

    /** what was on screen when a step failed, for the log */
    override func tearDown() {
        if testRun?.hasSucceeded == false {
            shot("failed")
            print("=== screen\n\(app.debugDescription)\n=== end")
        }
        app.terminate()
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func press(_ b: XCUIRemote.Button, _ n: Int = 1) {
        for _ in 0..<n {
            remote.press(b)
            usleep(350_000)
        }
    }

    /** press until it has the focus */
    private func go(_ b: XCUIRemote.Button, to el: XCUIElement, _ what: String, tries: Int = 8) {
        XCTAssertTrue(el.waitForExistence(timeout: 20), "\(what) isn't there")
        for _ in 0..<tries where !(el.exists && el.hasFocus) { press(b) }
        XCTAssertTrue(el.exists && el.hasFocus, "can't reach \(what)")
    }

    private func signIn() {
        let me = app.buttons["Edison"].firstMatch
        XCTAssertTrue(me.waitForExistence(timeout: 60), "no profiles")
        // one press: a profile has the focus as soon as they are there
        usleep(800_000)
        XCTAssertTrue(me.hasFocus, "the profile isn't under focus")
        press(.select)
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 20), "not signed in")
    }

    /** to the tab bar, then along it */
    private func openTab(_ name: String) {
        let tab = app.tabBars.buttons[name]
        for _ in 0..<12 where !app.tabBars.buttons.allElementsBoundByIndex.contains(where: \.hasFocus) { press(.up) }
        for _ in 0..<8 where !tab.hasFocus { press(.right) }
        for _ in 0..<8 where !tab.hasFocus { press(.left) }
        XCTAssertTrue(tab.hasFocus, "can't reach the \(name) tab")
        usleep(1_200_000)
    }

    /** what the server was told: the events of every playback report so far */
    private func events() throws -> [String] {
        let calls = try fetch("/__fake/calls") as? [[String: Any]] ?? []
        return calls.compactMap { c in
            guard let p = c["path"] as? String, p.contains("/Sessions/Playing") else { return nil }
            return p
        }
    }

    private func fetch(_ path: String) throws -> Any {
        try JSONSerialization.jsonObject(with: Data(contentsOf: URL(string: server + path)!))
    }

    private func waitForPlaying(more: Int, _ what: String) throws {
        // (the simulator's first film takes a while: its video decoder starts cold)
        let from = Date()
        for _ in 0..<120 {
            if try events().filter({ $0.hasSuffix("/Sessions/Playing") }).count > more {
                print("=== \(what) played after \(Int(Date().timeIntervalSince(from) * 1000)) ms")
                return
            }
            usleep(500_000)
        }
        shot("not-playing")
        XCTFail("\(what) never played")
    }

    private func starts() throws -> Int { try events().filter { $0.hasSuffix("/Sessions/Playing") }.count }

    func testFilmPlaysAndComesBackToItsPage() throws {
        signIn()
        shot("home")
        let before = try starts()
        // the banner's film
        go(.down, to: app.buttons["Details"].firstMatch, "the banner")
        press(.select)
        XCTAssertTrue(app.staticTexts["title-name"].waitForExistence(timeout: 15), "no title page")
        shot("title")
        XCTAssertTrue(app.buttons["Resume"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Start over"].exists)
        if !app.buttons["Resume"].hasFocus { go(.down, to: app.buttons["Resume"], "Resume") }
        go(.right, to: app.buttons["Start over"], "Start over")
        press(.select)
        try waitForPlaying(more: before, "the film")
        sleep(3)
        shot("playing")
        XCTAssertFalse(app.otherElements["player-error"].exists)
        // Back puts the player's bar away first when it is up, then leaves; the page behind has the focus again
        let page = [app.buttons["Resume"], app.buttons["Play"], app.buttons["Start over"]]
        for _ in 0..<3 where !page.contains(where: { $0.exists && $0.hasFocus }) {
            press(.menu)
            sleep(2)
        }
        XCTAssertTrue(page.contains { $0.exists && $0.hasFocus }, "Back doesn't leave the film")
        XCTAssertTrue(try events().contains { $0.hasSuffix("/Sessions/Playing/Stopped") }, "the server never heard the stop")
        // once more: warm
        let again = try starts()
        press(.select)
        try waitForPlaying(more: again, "the film, second time,")
    }

    /** another quality from the player's own menu: the film goes on from the same spot, in a new session */
    func testQualitySwitchKeepsTheSpot() throws {
        signIn()
        go(.down, to: app.buttons["Details"].firstMatch, "the banner")
        press(.select)
        go(.down, to: app.buttons["Resume"], "Resume")
        go(.right, to: app.buttons["Start over"], "Start over")
        let before = try starts()
        press(.select)
        try waitForPlaying(more: before, "the film")
        sleep(6)
        let quality = app.buttons["Quality"].firstMatch
        for _ in 0..<4 where !quality.exists { press(.up) }
        shot("player-bar")
        XCTAssertTrue(quality.exists, "no Quality menu in the player")
        for _ in 0..<3 where !["Language", "Subtitles", "Quality", "Sleep timer"].contains(where: { app.buttons[$0].firstMatch.hasFocus }) { press(.up) }
        for _ in 0..<5 where !quality.hasFocus { press(.left) }
        for _ in 0..<5 where !quality.hasFocus { press(.right) }
        press(.select)
        let pick = app.buttons["720p"].firstMatch
        XCTAssertTrue(pick.waitForExistence(timeout: 5), "the menu has no 720p")
        shot("quality-menu")
        for _ in 0..<7 where !pick.hasFocus { press(.down) }
        for _ in 0..<7 where !pick.hasFocus { press(.up) }
        let playing = try starts()
        press(.select)
        try waitForPlaying(more: playing, "the film at 720p")
        // the new session starts where the old one was, not at the beginning
        let calls = try fetch("/__fake/calls") as? [[String: Any]] ?? []
        let last = calls.last { ($0["path"] as? String)?.hasSuffix("/Sessions/Playing") == true }
        let ticks = ((last?["body"] as? [String: Any])?["PositionTicks"] as? NSNumber)?.doubleValue ?? 0
        XCTAssertGreaterThan(ticks / 10_000_000, 4, "the switch lost the spot")
    }

    func testEverySectionShowsItsTitles() throws {
        signIn()
        for name in ["Movies", "Shows"] {
            openTab(name)
            go(.down, to: app.buttons["Details"].firstMatch, "the \(name) banner")
            press(.down)
            XCTAssertFalse(app.buttons["Details"].firstMatch.exists && app.buttons["Details"].firstMatch.hasFocus, "\(name) has no rows")
            shot(name)
        }
        openTab("My List")
        press(.down)
        go(.left, to: app.buttons["The Long Meridian"].firstMatch, "the first title of My List")
        shot("My List")
        openTab("Sports")
        shot("Sports")
        openTab("Search")
        XCTAssertTrue(app.searchFields.firstMatch.waitForExistence(timeout: 10), "no search field")
        shot("Search")
    }

    func testLiveChannelPlays() throws {
        signIn()
        openTab("Live")
        XCTAssertTrue(app.staticTexts["Channels"].waitForExistence(timeout: 20), "no channels")
        shot("Live")
        let tiles = app.buttons.matching(NSPredicate(format: "identifier CONTAINS '-channel-'"))
        for _ in 0..<6 where !tiles.allElementsBoundByIndex.contains(where: \.hasFocus) { press(.down) }
        XCTAssertTrue(tiles.allElementsBoundByIndex.contains(where: \.hasFocus), "can't reach a channel")
        let before = try starts()
        press(.select)
        try waitForPlaying(more: before, "the channel")
        sleep(3)
        shot("channel")
        XCTAssertFalse(app.otherElements["player-error"].exists)
    }
}

final class SubtitleTests: XCTestCase {
    func testReadsAFile() {
        let cues = VTT.parse("WEBVTT\r\n\r\n1\r\n00:00:01.000 --> 00:00:02.500 line:80%\r\n<i>Where</i> are\r\nyou &amp; me?\r\n\r\n00:31.000 --> 00:33.000\r\nCome back!")
        XCTAssertEqual(cues, [Cue(start: 1, end: 2.5, text: "Where are\nyou & me?"), Cue(start: 31, end: 33, text: "Come back!")])
        XCTAssertEqual(VTT.text(cues, at: 1.2), "Where are\nyou & me?")
        XCTAssertEqual(VTT.text(cues, at: 2.5), "")
    }
}
