// evsiu Media for Android TV / Google TV / Fire TV / NVIDIA Shield.
//   :app  — the Android app (WebView shell for the web UI + native Media3 player)
//   :core — plain Kotlin/JVM: capability mapping, remote keys, frame-rate matching, server check, bridge payloads
//   :home — evsiu Home, the Zidoo's Apple-TV-style home screen (own small app, talks to :app through HomeLinkProvider)
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // GeckoView (the gecko build only)
        maven("https://maven.mozilla.org/maven2/") {
            content { includeGroup("org.mozilla.geckoview") }
        }
    }
}

rootProject.name = "evsiu-cinema-android-tv"
include(":app", ":core", ":home")
