// evsiu Home: the Apple-TV-style home screen for Edison's Zidoo, its own small app (no web engine) so it stays on screen while
// evsiu Media updates, starts fast at power-on, and updates on its own. Same signing key as evsiu Media (the media app only
// answers apps with its own signature: HomeLinkProvider).
plugins {
    alias(libs.plugins.android.application)
}

fun prop(name: String, env: String, default: String): String =
    System.getenv(env)?.takeIf { it.isNotBlank() } ?: (findProperty(name) as String?) ?: default

val keystorePath: String? = System.getenv("EVSIU_KEYSTORE")?.takeIf { file(it).exists() }

android {
    namespace = "com.evsiu.home"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.evsiu.home"
        minSdk = 25
        targetSdk = 36
        versionCode = prop("evsiu.versionCode", "EVSIU_VERSION_CODE", "1").toInt()
        versionName = prop("evsiu.versionName", "EVSIU_VERSION_NAME", "0.1.0")
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("EVSIU_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("EVSIU_KEY_ALIAS")
                keyPassword = System.getenv("EVSIU_KEY_PASSWORD")
                enableV1Signing = true
                enableV2Signing = true
            }
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        lintConfig = file("lint.xml")
    }
}

dependencies {
    implementation(project(":core"))
}
