// evsiu Media for Android TV / Google TV / Fire TV / NVIDIA Shield.
//   :app  — the Android app (WebView shell for the web UI + native Media3 player)
//   :core — plain Kotlin/JVM: capability mapping, remote keys, frame-rate matching, server check, bridge payloads
// evsiu Home (the Zidoo home screen) is its own project now: github.com/evsiu/evsiu-home (talks to :app through HomeLinkProvider)
pluginManagement {
    // Google's own copy of Maven Central, asked first: Maven Central refuses busy GitHub runners (429), and Gradle gives up on
    // a repository that refuses instead of trying the next one. Files too new for the copy still come from Maven Central.
    val centralMirror = "https://maven-central.storage-download.googleapis.com/maven2/"
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        maven(centralMirror) { name = "MavenCentralMirror" }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    val centralMirror = "https://maven-central.storage-download.googleapis.com/maven2/"
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        maven(centralMirror) { name = "MavenCentralMirror" }
        mavenCentral()
        // GeckoView (the gecko build only) comes from Mozilla and nowhere else: asked after Maven Central, a busy hour there (429) stopped
        // the build before Mozilla was ever asked
        exclusiveContent {
            forRepository { maven("https://maven.mozilla.org/maven2/") { name = "Mozilla" } }
            filter { includeGroup("org.mozilla.geckoview") }
        }
    }
}

rootProject.name = "evsiu-cinema-android-tv"
include(":app", ":core")
