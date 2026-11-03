// Local-only stand-in for kotlin-test (the sandbox that wrote this module could not reach Maven Central). Gradle/CI
// uses the real org.jetbrains.kotlin:kotlin-test; this file is NOT part of any Gradle source set.
// Compiled with -Xallow-kotlin-package by run-local-tests.sh.
@file:OptIn(kotlin.contracts.ExperimentalContracts::class)

package kotlin.test

import kotlin.contracts.contract

@Retention(AnnotationRetention.RUNTIME)
@Target(AnnotationTarget.FUNCTION)
annotation class Test

class AssertionFailed(msg: String) : AssertionError(msg)

fun <T> assertEquals(expected: T, actual: T, message: String? = null) {
    if (expected != actual) throw AssertionFailed("${message?.let { "$it: " } ?: ""}expected <$expected> but was <$actual>")
}

fun assertTrue(actual: Boolean, message: String? = null) {
    if (!actual) throw AssertionFailed(message ?: "expected true")
}

fun assertFalse(actual: Boolean, message: String? = null) {
    if (actual) throw AssertionFailed(message ?: "expected false")
}

fun assertNull(actual: Any?, message: String? = null) {
    if (actual != null) throw AssertionFailed("${message?.let { "$it: " } ?: ""}expected null but was <$actual>")
}

fun <T : Any> assertNotNull(actual: T?, message: String? = null): T {
    contract { returns() implies (actual != null) }
    if (actual == null) throw AssertionFailed(message ?: "expected a value")
    return actual
}

inline fun <reified T : Any> assertIs(value: Any?, message: String? = null): T {
    if (value !is T) throw AssertionError((message ?: "") + " expected ${T::class.java.name} but was $value")
    return value
}
