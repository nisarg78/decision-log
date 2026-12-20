#!/usr/bin/env bash
# usage: mutate.sh <name> <file> <python-replace-old> <python-replace-new>
set -u
cd /tmp/release/mut
name=$1; file=$2; old=$3; new=$4
rm -rf src public; cp -r /tmp/release/src.orig src; cp -r /tmp/release/public.orig public
python3 -I - "$file" "$old" "$new" <<'PY'
import sys
f,old,new=sys.argv[1:4]
t=open(f).read()
assert t.count(old)==1, f"pattern count {t.count(old)}"
open(f,'w').write(t.replace(old,new))
PY
echo "== mutant $name: $file"; diff <(cat /tmp/release/${file/src/src.orig}) "$file" | head -6
WRANGLER_SEND_METRICS=false npx vitest run test/ 2>&1 | grep -E "Test Files|Tests  |FAIL|×" | head -8
rm -rf src public; cp -r /tmp/release/src.orig src; cp -r /tmp/release/public.orig public
