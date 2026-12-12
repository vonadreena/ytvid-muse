#!/usr/bin/env bash
# Secret-free probe for the saved Muse hook. Does not start or change services.
# Exit 0: healthy or intentionally stopped; exit 1: recovery is needed.
set -euo pipefail

if [[ $# -ne 3 || ! "$2" =~ ^[0-9]{1,5}$ ]]; then
  printf '%s\n' '{"status":"unhealthy","reason":"invalid probe configuration"}'
  exit 1
fi

state_root=$1
api_port=$2
api_socket=$3
if (( 10#$api_port < 1 || 10#$api_port > 65535 )) || [[ "$state_root" != /* || "$api_socket" != /* ]]; then
  printf '%s\n' '{"status":"unhealthy","reason":"invalid probe configuration"}'
  exit 1
fi

if [[ -e "$state_root/bootstrap/STOPPED" ]]; then
  printf '%s\n' '{"status":"stopped"}'
  exit 0
fi

valid_health() {
  node -e '
    let input = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => {
      input += chunk;
      if (input.length > 8192) process.exit(1);
    });
    process.stdin.on("end", () => {
      try {
        const v = JSON.parse(input);
        process.exit(v.service === "ytvid-muse-api" && v.ok === true &&
          v.database === "reachable" && v.redis === true && v.worker === true ? 0 : 1);
      } catch { process.exit(1); }
    });
  ' 2>/dev/null
}

probe() {
  local body
  body=$(curl --silent --fail --connect-timeout 1 --max-time 3 --max-filesize 8192 "$@") || return 1
  printf '%s' "$body" | valid_health
}

if probe "http://127.0.0.1:$api_port/health" &&
   probe --unix-socket "$api_socket" "http://localhost/health"; then
  printf '%s\n' '{"status":"healthy"}'
else
  printf '%s\n' '{"status":"unhealthy","reason":"runtime or bridge not ready"}'
  exit 1
fi
