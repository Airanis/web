#!/usr/bin/env bash
# Puts the web app (last commit, local mode) in site/, for the mode without a server. Run before electron or electron-builder.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf site
bash ../tools/build-pages.sh "$PWD/site" >/dev/null
# While working on it: DRAFT=1 takes the files as they are now, committed or not.
if [ -n "${DRAFT:-}" ]; then cp -r ../js ../css ../run.html ../connected.html site/; fi
# In its own window the app may also call a model at home, which has no certificate (http://192.168.…).
python3 - site/index.html <<'P'
import sys
p = sys.argv[1]; s = open(p, encoding="utf-8").read(); a = "http://localhost:* http://127.0.0.1:*"
assert s.count(a) == 1
open(p, "w", encoding="utf-8").write(s.replace(a, "http:"))
P
rm -f site/sw.js site/CNAME
python3 - site/config.json <<'P'
import json, sys
p = sys.argv[1]; c = json.load(open(p, encoding="utf-8")); c["desktop"] = True
json.dump(c, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
P
cp ../icons/icon-512.png icon.png
