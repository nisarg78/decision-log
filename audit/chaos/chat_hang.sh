#!/bin/bash
cd /tmp/chaos; C=./c.sh; J='-H Content-Type:application/json'; F=http://127.0.0.1:8714
T=$($C POST /api/chat/threads $J -d '{}' | head -1 | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
echo "== stream hang before headers"
curl -s -XPOST $F/__mode -d '{"stream":"hang","count":1}' >/dev/null
$C POST /api/chat/threads/$T/messages $J -d '{"content":"hang test"}' -N | tail -4
echo "== stream hang after first piece"
curl -s -XPOST $F/__mode -d '{"stream":"streamhang","count":1}' >/dev/null
$C POST /api/chat/threads/$T/messages $J -d '{"content":"hang test 2"}' -N | tail -6
$C GET /api/chat/threads/$T | python3 -c "import sys,json;d=json.loads(sys.stdin.readline());print([(m['role'],m['content'][:60]) for m in d['messages']])"
echo "== stream 429 retry-after 30"
curl -s -XPOST $F/__mode -d '{"stream":"429-long","count":1}' >/dev/null
$C POST /api/chat/threads/$T/messages $J -d '{"content":"429 test"}' -N | tail -4
echo "== stream drop mid-way"
curl -s -XPOST $F/__mode -d '{"stream":"drop","count":1}' >/dev/null
$C POST /api/chat/threads/$T/messages $J -d '{"content":"drop test"}' -N | tail -6
sleep 1
$C GET /api/chat/threads/$T | python3 -c "import sys,json;d=json.loads(sys.stdin.readline());print([(m['role'],m['content'][:80]) for m in d['messages']])"
