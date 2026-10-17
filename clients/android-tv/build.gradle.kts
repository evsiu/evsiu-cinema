// Root build. AGP 9 compiles Kotlin itself ("built-in Kotlin"), so :app applies no Kotlin plugin; declaring the Kotlin
// Gradle plugin here (apply false) puts KGP 2.4.10 on the shared build classpath, which both :core and AGP's built-in
// Kotlin then use (instead of the older KGP AGP depends on).
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.jvm) apply false
}
