#!/bin/bash
# Verifies the pure-JVM range-server core over real loopback TCP without the
# Android SDK: compiles LoopbackRangeServer.kt + the harness with the cached
# Kotlin compiler and runs all six checks. Needs a warm Gradle cache
# (kotlin-compiler-embeddable, kotlin-stdlib, coroutines, trove, annotations).
set -euo pipefail
MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/fotos-range-server-jvm.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT

find_jar() {
  find /Users/gecko/.gradle "$HOME/.gradle" -name "$1" 2>/dev/null | grep -v sources | head -1
}

KOTLINC_JAR="$(find_jar kotlin-compiler-embeddable-2.1.20.jar)"
STDLIB="$(find_jar kotlin-stdlib-2.1.20.jar)"
COROUTINES="$(find_jar kotlinx-coroutines-core-jvm-1.10.2.jar)"
TROVE="$(find_jar trove4j-1.0.20200330.jar)"
ANNOT="$(find_jar annotations-13.0.jar)"
for jar in KOTLINC_JAR STDLIB COROUTINES TROVE ANNOT; do
  if [ -z "${!jar}" ]; then echo "missing jar for $jar (warm the Gradle cache first)" >&2; exit 2; fi
done

CP="$KOTLINC_JAR:$STDLIB:$COROUTINES:$TROVE:$ANNOT"
java -cp "$CP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect \
  -cp "$STDLIB" -d "$OUT" \
  "$MODULE_ROOT/android/src/main/java/expo/modules/fotosrangeserver/LoopbackRangeServer.kt" \
  "$MODULE_ROOT/android/src/test/java/expo/modules/fotosrangeserver/LoopbackRangeServerHarness.kt"
java -cp "$OUT:$STDLIB" expo.modules.fotosrangeserver.LoopbackRangeServerHarnessKt
