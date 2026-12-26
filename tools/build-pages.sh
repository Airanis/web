#!/usr/bin/env bash
# Builds the static site of the app without a server (local mode), for GitHub Pages or any static host.
# Usage: tools/build-pages.sh <output folder> [domain]
# Only committed files of the app are taken (no config.json of an installation can slip in).
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?output folder}"; domain="${2:-}"
[ ! -e "$out" ] || [ -z "$(ls -A "$out")" ] || { echo "$out is not empty" >&2; exit 1; }
mkdir -p "$out"
git archive HEAD index.html connected.html connectors.json run.html manifest.webmanifest sw.js css js icons anonymize LICENSE NOTICE | tar -x -C "$out"
cat > "$out/config.json" <<'J'
{
  "name": "Airanis",
  "local": true,
  "welcome": { "en": "How can I help?", "fr": "Comment puis-je t'aider ?" },
  "lang": "",
  "memoryName": "chat"
}
J
# A static host sets no header: the policy goes in the page. Any https API may be called (the person chooses it), a
# model on this very computer too; scripts, styles and pictures come from the app only.
python3 - "$out/index.html" <<'P'
import sys
p = sys.argv[1]; s = open(p, encoding="utf-8").read()
csp = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src blob: data:; "
       "connect-src 'self' https: http://localhost:* http://127.0.0.1:*; manifest-src 'self'; frame-src 'self'; worker-src 'self'; "
       "base-uri 'none'; form-action 'none'")
mark = '  <meta charset="utf-8">\n'
assert s.count(mark) == 1
open(p, "w", encoding="utf-8").write(s.replace(mark, mark + f'  <meta http-equiv="Content-Security-Policy" content="{csp}">\n'))
P
touch "$out/.nojekyll"
[ -z "$domain" ] || echo "$domain" > "$out/CNAME"
