#!/usr/bin/env bash
# Puts the build of the last commit on the gh-pages branch, which GitHub Pages serves. Usage: tools/publish-pages.sh <domain>
set -euo pipefail
cd "$(dirname "$0")/.."
domain="${1:?domain}"
tmp="$(mktemp -d)"
trap 'git worktree remove --force "$tmp/branch" 2>/dev/null || true; git branch -D -q pages-build 2>/dev/null || true; rm -rf "$tmp"' EXIT
bash tools/build-pages.sh "$tmp/build" "$domain"
if git fetch -q origin gh-pages 2>/dev/null; then git worktree add -q --detach "$tmp/branch" FETCH_HEAD
else git worktree add -q --detach "$tmp/branch"; git -C "$tmp/branch" checkout -q --orphan pages-build; fi
git -C "$tmp/branch" rm -rqf --ignore-unmatch . 
cp -r "$tmp/build/." "$tmp/branch/"
git -C "$tmp/branch" add -A
if git -C "$tmp/branch" rev-parse -q --verify HEAD >/dev/null && git -C "$tmp/branch" diff --cached --quiet; then echo "nothing new"; exit 0; fi
git -C "$tmp/branch" commit -q -m "App without a server, from $(git rev-parse --short HEAD)"
git -C "$tmp/branch" push -q origin HEAD:refs/heads/gh-pages
echo "gh-pages: $(git -C "$tmp/branch" rev-parse --short HEAD)"
