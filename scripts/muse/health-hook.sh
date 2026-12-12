#!/usr/bin/env bash
# Thin adapter for the observed official Muse Bash hook runtime.
set -euo pipefail
source "${HATCH_HOOK_RUNTIME:?Muse hook runtime is required}"
if [[ $# -ne 3 ]]; then
  wake "ytvid detector configuration requires repair" '{"status":"blocked"}'
  exit 0
fi
probe_path="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/detect-health.sh"
result=$(bash "$probe_path" "$1" "$2" "$3" 2>/dev/null) || result='{"status":"unhealthy"}'
case "$result" in
  '{"status":"healthy"}'|'{"status":"stopped"}')
    hook_state_set '{}'
    silent "ytvid healthy or intentionally stopped" "$result"
    exit 0
    ;;
esac
now=$(date +%s)
state=$(hook_state_get)
last=0
# Bash-only parsing keeps failure detection usable when Node is missing after
# guest replacement. The official helper supplies a validated JSON object.
if [[ "$state" =~ \"lastWake\"[[:space:]]*:[[:space:]]*([0-9]{1,12})[[:space:]]*[,}] ]]; then
  last=$((10#${BASH_REMATCH[1]}))
fi
# A future timestamp (clock adjustment) must not suppress repair forever.
if (( last > 0 && now >= last && now - last < 900 )); then
  silent "ytvid recovery cooldown" '{"status":"unhealthy","cooldown":true}'
else
  hook_state_set "{\"lastWake\":$now}"
  wake "ytvid runtime requires bounded recovery" '{"status":"unhealthy"}'
fi
