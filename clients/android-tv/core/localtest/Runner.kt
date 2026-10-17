// Local-only test runner: runs every @kotlin.test.Test method of the given classes and prints a JUnit-like summary.
package localtest

fun main(args: Array<String>) {
    var passed = 0
    val failures = mutableListOf<String>()
    for (name in args) {
        val cls = Class.forName(name)
        for (m in cls.declaredMethods.sortedBy { it.name }) {
            if (m.annotations.none { it.annotationClass.qualifiedName == "kotlin.test.Test" }) continue
            val inst = cls.getDeclaredConstructor().newInstance()
            try {
                m.invoke(inst)
                passed++
                println("  ok   ${cls.simpleName}.${m.name}")
            } catch (e: java.lang.reflect.InvocationTargetException) {
                failures += "${cls.simpleName}.${m.name}: ${e.targetException}"
                println("  FAIL ${cls.simpleName}.${m.name}: ${e.targetException}")
            }
        }
    }
    println("${passed + failures.size} tests, $passed passed, ${failures.size} failed")
    if (failures.isNotEmpty()) kotlin.system.exitProcess(1)
}
