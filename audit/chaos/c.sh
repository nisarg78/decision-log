#!/bin/bash
# usage: c.sh METHOD PATH [curl args...]
B=http://127.0.0.1:8704
M=$1; P=$2; shift 2
curl -s -w '\n[HTTP %{http_code} %{time_total}s]\n' -X $M -H "Cookie: dl_session=$(cat /tmp/chaos/cookie)" -H "Origin: $B" "$@" "$B$P"
