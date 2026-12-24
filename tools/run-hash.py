#!/usr/bin/env python3
"""Writes in run.html the hash of its script, the only one its policy lets run. After any change of it: tools/run-hash.py"""
import base64, hashlib, pathlib, re, sys
f = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parent.parent / "run.html")
s = f.read_text("utf-8")
digest = base64.b64encode(hashlib.sha256(re.search(r"<script>(.*?)</script>", s, re.S)[1].encode()).digest()).decode()
f.write_text(re.sub(r"script-src '[^']*'", f"script-src 'sha256-{digest}'", s, count=1), "utf-8")
