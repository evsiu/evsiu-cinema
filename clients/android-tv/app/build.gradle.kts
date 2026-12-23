// The Android app. Kotlin is compiled by AGP 9's built-in Kotlin support (no kotlin-android plugin).
plugins {
    alias(libs.plugins.android.application)
}

fun prop(name: String, env: String, default: String): String =
    System.getenv(env)?.takeIf { it.isNotBlank() } ?: (findProperty(name) as String?) ?: default

// Release signing from the environment (CI writes the keystore from repository secrets). Without it, release builds
// are signed with the debug key so they still install — fine for sideloading on your own TVs, but an update signed
// with a different key needs an uninstall first (see INSTALL-FIRETV.md).
val keystorePath: String? = System.getenv("EVSIU_KEYSTORE")?.takeIf { file(it).exists() }

android {
    namespace = "com.evsiu.cinema.tv"
    // 37.2: GeckoView 162 (gecko flavor) and the androidx.core it brings compile against API 37.2. Compiling against a newer
    // API changes nothing at run time (targetSdk stays 36, minSdk 25).
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.evsiu.cinema.tv"
        // 25 = Android 7.1 (Fire OS 6, the oldest Fire TV Stick 4K firmware); Fire OS 7 = API 28, Fire OS 8 = API 30
        minSdk = 25
        targetSdk = 36
        versionCode = prop("evsiu.versionCode", "EVSIU_VERSION_CODE", "1").toInt()
        versionName = prop("evsiu.versionName", "EVSIU_VERSION_NAME", "0.1.0")
        // optional: pre-fill the first-run server field (e.g. -Pevsiu.defaultServer=http://192.168.1.20:8095)
        buildConfigField("String", "DEFAULT_SERVER", "\"${prop("evsiu.defaultServer", "EVSIU_DEFAULT_SERVER", "")}\"")
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("EVSIU_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("EVSIU_KEY_ALIAS")
                keyPassword = System.getenv("EVSIU_KEY_PASSWORD")
                // v1 (JAR) + v2: Fire OS' older package parser is fussier than stock Android
                enableV1Signing = true
                enableV2Signing = true
            }
        }
    }

    // Two builds of the same app (same id, same signature, one replaces the other):
    //  standard: the page in the system web view (every box with a current one)
    //  gecko:    brings its own engine, GeckoView, for boxes whose web view is too old and can't be updated (the Zidoo Z9X 8K: 83).
    //            Chosen per box: the updater asks the server for the gecko build where the web view is below the floor.
    flavorDimensions += "engine"
    productFlavors {
        create("standard") {
            dimension = "engine"
            buildConfigField("String", "ENGINE", "\"standard\"")
        }
        create("gecko") {
            dimension = "engine"
            buildConfigField("String", "ENGINE", "\"gecko\"")
            // GeckoView needs Android 8 (the Zidoo runs 11). Both ARM engines: the Zidoo Z9X has a 64-bit CPU but very likely a
            // 32-bit Android (an arm64-only build was refused with "App not installed", 19 Dec 2026); Android picks the right one.
            minSdk = 26
            // (EVSIU_GECKO_ABIS: the emulator test builds it for x86_64, .github/workflows/tv-emulators.yml)
            ndk { abiFilters += prop("evsiu.geckoAbis", "EVSIU_GECKO_ABIS", "armeabi-v7a,arm64-v8a").split(",") }
        }
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        // TV-only app: no touch, landscape, leanback banner — see lint.xml for the deliberate exceptions
        lintConfig = file("lint.xml")
        sarifReport = true
        htmlReport = true
    }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "META-INF/AL2.0", "META-INF/LGPL2.1")
    }
}

dependencies {
    implementation(project(":core"))
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.exoplayer.hls)
    implementation(libs.media3.ui)
    "geckoImplementation"(libs.geckoview)
}
