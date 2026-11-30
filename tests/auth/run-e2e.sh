#!/usr/bin/env bash
# End-to-end test of the connector's authentication modes through the real clickhouse-jdbc driver.
#
# Starts a ClickHouse container and tests/auth/fake_jwt_proxy.py in front of it (a stand-in for
# ClickHouse Cloud's JWT validation, which open-source ClickHouse does not have). For each driver
# version it builds the URL + properties with the connector's own JS, connects through the proxy,
# and checks:
#   * JWT mode with a valid token connects as the token's `sub` user
#   * JWT mode with an expired / wrongly signed token is rejected
#   * username/password mode still works
# Requires: docker, node, java 11+, python3.  DRIVER_VERSIONS: space/comma list.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# 0.9.8 is left out of the default list: on main it rejects the connector's typeMappings URL
# parameter for every auth mode (issue #106), which has nothing to do with authentication.
DRIVER_VERSIONS="${DRIVER_VERSIONS:-0.9.6 0.11.1}"; DRIVER_VERSIONS="${DRIVER_VERSIONS//,/ }"
# Pinned: driver 0.9.6 fails on ClickHouse 26.11 ("Invalid LZ4 magic byte") in every auth mode.
CH_IMAGE="${CH_IMAGE:-clickhouse/clickhouse-server:26.6}"
CH_PORT="${CH_PORT:-18124}"; PROXY_PORT="${PROXY_PORT:-18125}"
NAME=tableau-jwt-e2e
KEY="e2e-$(date +%s)-$RANDOM"
JWT_USER=tableau_jwt

LOGS="$(mktemp -d)"
cleanup() { [ -n "${PROXY_PID:-}" ] && kill "$PROXY_PID" 2>/dev/null; docker rm -f "$NAME" >/dev/null 2>&1; rm -rf "$LOGS"; }
trap cleanup EXIT
# On failure, show what the server, the proxy and the driver said.
dump() { echo "--- clickhouse ---"; docker logs --tail 30 "$NAME" 2>&1; echo "--- proxy ---"; tail -30 "$LOGS/proxy.log"
         echo "--- last java stderr ---"; tail -30 "$LOGS/java.err" 2>/dev/null; }
die() { echo "$*"; dump; exit 1; }

docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" -p "127.0.0.1:$CH_PORT:8123" \
  -e CLICKHOUSE_USER=default -e CLICKHOUSE_PASSWORD=e2e -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 \
  "$CH_IMAGE" >/dev/null || exit 1
ready=0; for _ in $(seq 60); do curl -sf "http://127.0.0.1:$CH_PORT/ping" >/dev/null && { ready=1; break; }; sleep 1; done
[ $ready = 1 ] || die "ClickHouse did not come up on port $CH_PORT within 60s"
curl -sf -u default:e2e "http://127.0.0.1:$CH_PORT/" \
  --data-binary "CREATE USER IF NOT EXISTS $JWT_USER IDENTIFIED WITH no_password" || die "could not create user $JWT_USER"

python3 "$HERE/fake_jwt_proxy.py" serve --listen "$PROXY_PORT" --upstream "127.0.0.1:$CH_PORT" --key "$KEY" --log \
  2>"$LOGS/proxy.log" &
PROXY_PID=$!
ready=0; for _ in $(seq 20); do curl -sf "http://127.0.0.1:$PROXY_PORT/ping" >/dev/null && { ready=1; break; }; sleep 0.5; done
[ $ready = 1 ] && kill -0 "$PROXY_PID" 2>/dev/null || die "the JWT proxy did not come up on port $PROXY_PORT"

VALID=$(python3 "$HERE/fake_jwt_proxy.py" mint --key "$KEY" --sub "$JWT_USER")
EXPIRED=$(python3 "$HERE/fake_jwt_proxy.py" mint --key "$KEY" --sub "$JWT_USER" --exp-seconds -60)
FORGED=$(python3 "$HERE/fake_jwt_proxy.py" mint --key "wrong-key" --sub "$JWT_USER")

fail=0
# check <label> <expect> <auth> <user> <password>
#   expect: "OK <user>" for a successful connect, or "FAIL:<regex>" - the failure must match the regex,
#   so a dead proxy or a driver-side error cannot pass as "token rejected".
check() {
  local label=$1 expect=$2 json out ok=0
  json=$(CH_HOST=127.0.0.1 CH_PORT=$PROXY_PORT CH_AUTH=$3 CH_USER=$4 CH_PASSWORD=$5 node "$HERE/connection.js")
  out=$(java --class-path "$jar" "$HERE/JdbcConnect.java" "$json" 2>"$LOGS/java.err" | tail -1)
  case $expect in
    FAIL:*) [[ "$out" == FAIL* ]] && grep -Eq "${expect#FAIL:}" <<<"$out" && ok=1 ;;
    *)      [[ "$out" == "$expect" ]] && ok=1 ;;
  esac
  if [ $ok = 1 ]; then echo "  ok   $label: ${out:0:140}"; else echo "  FAIL $label: expected '$expect', got: $out"; fail=1; fi
}

for v in $DRIVER_VERSIONS; do
  jar="$HERE/.drivers/clickhouse-jdbc-$v-all-dependencies.jar"
  mkdir -p "$HERE/.drivers"
  [ -f "$jar" ] || curl -fsSL -o "$jar" \
    "https://repo1.maven.org/maven2/com/clickhouse/clickhouse-jdbc/$v/clickhouse-jdbc-$v-all-dependencies.jar" \
    || { echo "could not download driver $v"; fail=1; continue; }
  echo "=== clickhouse-jdbc $v ==="
  check "JWT, valid token"            "OK $JWT_USER" auth-pass ""      "$VALID"
  check "JWT, 'Bearer ' prefix pasted" "OK $JWT_USER" auth-pass ""      "Bearer $VALID"
  check "JWT, stale username kept"    "OK $JWT_USER" auth-pass default "$VALID"
  check "JWT, expired token"          "FAIL:Code: 516.*token expired" auth-pass ""  "$EXPIRED"
  check "JWT, wrong signature"        "FAIL:Code: 516.*bad signature" auth-pass ""  "$FORGED"
  check "username/password"           "OK default"   auth-user-pass default e2e
  check "username/password, wrong pw" "FAIL:Code: (194|516)"         auth-user-pass default nope
done

[ $fail -eq 0 ] && echo "ALL E2E CHECKS PASSED" || { echo "E2E CHECKS FAILED"; dump; exit 1; }
