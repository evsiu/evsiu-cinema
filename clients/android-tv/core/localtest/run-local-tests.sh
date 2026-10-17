#!/usr/bin/env bash
# Compile + test the pure-Kotlin core module WITHOUT Gradle or network, using the Kotlin compiler that ships inside a
# Gradle distribution (lib/kotlin-compiler-embeddable-*.jar). CI uses `./gradlew :core:test` instead.
#   GRADLE_HOME=/opt/gradle clients/android-tv/core/localtest/run-local-tests.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
core="$(dirname "$here")"
G="${GRADLE_HOME:-/opt/gradle}/lib"
jar() { ls "$G"/$1 2>/dev/null | head -1; }
CP_COMPILER="$(jar 'kotlin-compiler-embeddable-*.jar'):$(jar 'kotlin-stdlib-[0-9]*.jar'):$(jar 'kotlin-script-runtime-*.jar'):$(jar 'kotlin-reflect-*.jar'):$(jar 'kotlin-daemon-embeddable-*.jar'):$(jar 'trove4j-*.jar'):$(jar 'annotations-*.jar'):$(jar 'kotlinx-coroutines-core-jvm-*.jar')"
[ -n "$(jar 'kotlin-compiler-embeddable-*.jar')" ] || { echo "no kotlin-compiler-embeddable in $G" >&2; exit 2; }
STDLIB="$(jar 'kotlin-stdlib-[0-9]*.jar')"
out="${TMPDIR:-/tmp}/evsiu-core-localtest"
rm -rf "$out" && mkdir -p "$out/main" "$out/test"
kc() { java -cp "$CP_COMPILER" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-reflect -no-stdlib -cp "$STDLIB${1:+:$1}" -jvm-target 17 "${@:2}"; }
echo "kotlinc (embedded): $(basename "$(jar 'kotlin-compiler-embeddable-*.jar')")"
kc "" -Werror -d "$out/main" $(find "$core/src/main/kotlin" -name '*.kt')
kc "$out/main" -Xallow-kotlin-package -d "$out/test" "$here/KotlinTestShim.kt" "$here/Runner.kt" $(find "$core/src/test/kotlin" -name '*.kt')
classes=$(cd "$core/src/test/kotlin" && grep -h "^class [A-Za-z]*Test" -r . | sed 's/^class \([A-Za-z]*\).*/com.evsiu.cinema.core.\1/')
java -cp "$STDLIB:$out/main:$out/test:$core/src/test/resources" localtest.RunnerKt $classes
