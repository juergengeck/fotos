#!/bin/bash
set -euo pipefail
if [[ $# -ne 1 ]]; then
  echo "Usage: ./test-ios.sh <isolated-simulator-UDID>" >&2
  exit 2
fi
if ! command -v xcodegen >/dev/null 2>&1; then
  echo "XcodeGen is required to generate the temporary UIKit test project." >&2
  exit 2
fi
export FOTOS_TIMELINE_MODULE_ROOT
FOTOS_TIMELINE_MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FOTOS_TIMELINE_TEST_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/fotos-timeline-tests.XXXXXX")"
echo "UIKit test evidence: ${FOTOS_TIMELINE_TEST_SCRATCH}"
cp "${FOTOS_TIMELINE_MODULE_ROOT}/Tests/project.yml" "${FOTOS_TIMELINE_TEST_SCRATCH}/project.yml"
xcodegen generate --spec "${FOTOS_TIMELINE_TEST_SCRATCH}/project.yml" --project "${FOTOS_TIMELINE_TEST_SCRATCH}"
xcodebuild test \
  -project "${FOTOS_TIMELINE_TEST_SCRATCH}/FotosTimelineTests.xcodeproj" \
  -scheme FotosTimelineUIKitTests \
  -destination "id=$1" \
  -parallel-testing-enabled NO \
  -derivedDataPath "${FOTOS_TIMELINE_TEST_SCRATCH}/DerivedData" \
  -resultBundlePath "${FOTOS_TIMELINE_TEST_SCRATCH}/Tests.xcresult" \
  CODE_SIGNING_ALLOWED=NO
