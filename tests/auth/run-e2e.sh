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

cleanup() { [ -n "${PROXY_PID:-}" ] && kill "$PROXY_PID" 2>/dev/null; docker rm -f "$NAME" >/dev/null 2>&1; }
trap cleanup EXIT

docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" -p "127.0.0.1:$CH_PORT:8123" \
  -e CLICKHOUSE_USER=default -e CLICKHOUSE_PASSWORD=e2e -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 \
  "$CH_IMAGE" >/dev/null || exit 1
for _ in $(seq 60); do curl -sf "http://127.0.0.1:$CH_PORT/ping" >/dev/null && break; sleep 1; done
curl -sf -u default:e2e "http://127.0.0.1:$CH_PORT/" \
  --data-binary "CREATE USER IF NOT EXISTS $JWT_USER IDENTIFIED WITH no_password" || { echo "could not create user"; exit 1; }

python3 "$HERE/fake_jwt_proxy.py" serve --listen "$PROXY_PORT" --upstream "127.0.0.1:$CH_PORT" --key "$KEY" &
PROXY_PID=$!
for _ in $(seq 20); do curl -s "http://127.0.0.1:$PROXY_PORT/ping" >/dev/null && break; sleep 0.5; done

VALID=$(python3 "$HERE/fake_jwt_proxy.py" mint --key "$KEY" --sub "$JWT_USER")
EXPIRED=$(python3 "$HERE/fake_jwt_proxy.py" mint --key "$KEY" --sub "$JWT_USER" --exp-seconds -60)
FORGED=$(python3 "$HERE/fake_jwt_proxy.py" mint --key "wrong-key" --sub "$JWT_USER")

fail=0
# check <label> <expect: OK-user | FAIL> <auth> <user> <password>
check() {
  local label=$1 expect=$2 json out
  json=$(CH_HOST=127.0.0.1 CH_PORT=$PROXY_PORT CH_AUTH=$3 CH_USER=$4 CH_PASSWORD=$5 node "$HERE/connection.js")
  out=$(java --class-path "$jar" "$HERE/JdbcConnect.java" "$json" 2>/dev/null | tail -1)
  if [[ "$out" == "$expect"* ]]; then echo "  ok   $label: $out"; else echo "  FAIL $label: expected '$expect', got: $out"; fail=1; fi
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
  check "JWT, expired token"          "FAIL"         auth-pass ""      "$EXPIRED"
  check "JWT, wrong signature"        "FAIL"         auth-pass ""      "$FORGED"
  check "username/password"           "OK default"   auth-user-pass default e2e
  check "username/password, wrong pw" "FAIL"         auth-user-pass default nope
done

[ $fail -eq 0 ] && echo "ALL E2E CHECKS PASSED" || { echo "E2E CHECKS FAILED"; exit 1; }
