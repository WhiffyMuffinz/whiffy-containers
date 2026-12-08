#!/bin/bash
# In-container smoke test, run by CI as stdin to `bash`. curl is not installed
# here, so every HTTP check uses urllib.
set -uo pipefail
PASS=0
FAIL=0
RED='\033[0;31m'
GREEN='\033[0;32m'
RESET='\033[0m'

pass() {
  PASS=$((PASS + 1))
  echo -e "  ${GREEN}✓${RESET} $1"
}

fail() {
  FAIL=$((FAIL + 1))
  echo -e "  ${RED}✗${RESET} $1"
}

http_get() {
  python - "$1" <<'PY'
import sys
import urllib.request

try:
    with urllib.request.urlopen(sys.argv[1], timeout=5) as r:
        sys.stdout.write(r.read().decode())
except Exception:
    sys.exit(1)
PY
}

echo -e "\n=== MinerU smoke tests ===\n"

echo "[Runtime identity]"
if [ "$(id -u)" -ne 0 ]; then
  pass "runs as non-root (uid $(id -u))"
else
  fail "container is running as root"
  exit 1
fi

echo "[Removed packages stay removed]"
MISSING=$(python - <<'PY'
import importlib.util

gone = []
for name in ("gradio", "pandas", "modelscope", "jieba", "mineru_llama_cpp", "onnxruntime_ep_webgpu"):
    if importlib.util.find_spec(name) is None:
        gone.append(name)
print(",".join(gone))
PY
)
EXPECTED="gradio,pandas,modelscope,jieba,mineru_llama_cpp,onnxruntime_ep_webgpu"
if [ "$MISSING" = "$EXPECTED" ]; then
  pass "all 6 pruned distributions are absent"
else
  fail "expected absent [$EXPECTED] but found [$MISSING]"
fi

echo "[No GPU libraries]"
GPU=$(find / \( -name 'libcuda.so*' -o -name 'librocm.so*' -o -name 'libvulkan.so*' \) -not -path '/proc/*' 2>/dev/null | head -3)
if [ -z "$GPU" ]; then
  pass "no CUDA, ROCm or Vulkan libraries present"
else
  fail "GPU library found: $GPU"
fi

echo "[API startup]"
# Without a VLM URL the server demands mineru_llama_cpp, which this image
# removes. An unreachable port is fine here: startup does not dial it.
# --tier pins the advertised tiers: auto mode opens flash, basic and
# standard only on machines with at least 12 effective CPUs, which CI
# runners do not have.
mineru-api --host 127.0.0.1 --port 8765 \
  --tier "${SMOKE_TIER:-standard}" \
  --vlm-server-url "${SMOKE_VLM_URL:-http://127.0.0.1:9/}" \
  --vlm-model "${SMOKE_VLM_MODEL:-opendatalab/MinerU2.5-Pro-2605-1.2B}" \
  >/tmp/api.log 2>&1 &
API_PID=$!

cleanup() {
  kill $API_PID 2>/dev/null || true
}
trap cleanup EXIT

RETRY_INTERVAL=1
MAX_RETRY_INTERVAL=10
API_READY=false

for ((i = 1; i <= 40; i++)); do
  if ! kill -0 $API_PID 2>/dev/null; then
    fail "mineru-api process died unexpectedly"
    tail -20 /tmp/api.log
    exit 1
  fi
  if http_get http://127.0.0.1:8765/openapi.json >/dev/null 2>&1; then
    API_READY=true
    break
  fi
  sleep $RETRY_INTERVAL
  RETRY_INTERVAL=$((RETRY_INTERVAL * 2))
  if [ $RETRY_INTERVAL -gt $MAX_RETRY_INTERVAL ]; then
    RETRY_INTERVAL=$MAX_RETRY_INTERVAL
  fi
done

if [ "$API_READY" = true ]; then
  pass "mineru-api started and /openapi.json is responsive"
else
  fail "mineru-api failed to become ready within timeout"
  tail -20 /tmp/api.log
  exit 1
fi

echo "[Health]"
HEALTH=$(http_get http://127.0.0.1:8765/v1/health 2>/dev/null)
if [ -n "$HEALTH" ]; then
  pass "/v1/health answers"
  case "$HEALTH" in
    *'"version":"4.'*) pass "reports a 4.x version" ;;
    *) fail "does not report a 4.x version" ;;
  esac
  # When --tier is explicit, the server skips recommend_tiers() and never
  # publishes a runtime device snapshot, so the runtime field is absent.
  # This is expected; the device is still CPU, just not advertised.
  case "$HEALTH" in
    *'"device":"cpu"'*) pass "reports CPU runtime" ;;
    *'"runtime"'*) fail "reports a non-CPU runtime" ;;
    *) pass "runtime not published (explicit tier mode)" ;;
  esac
else
  fail "/v1/health did not answer"
fi

echo "[Tiers]"
TIERS=$(http_get http://127.0.0.1:8765/v1/tiers 2>/dev/null)
case "$TIERS" in
  *flash*basic*standard*) pass "advertises flash, basic and standard on CPU" ;;
  *) fail "unexpected tier list: ${TIERS:0:120}" ;;
esac

echo ""
echo -e "=== Results: ${GREEN}${PASS} passed${RESET}, ${RED}${FAIL} failed${RESET} ==="
if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
exit 0
