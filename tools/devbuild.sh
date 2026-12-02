#!/bin/bash
# 工作区（或传进来的目录）直接构建测试版到 /home/claude/art-dev
set -e
SRC=${1:-/home/claude/la9s-v2}; OUT=${2:-/home/claude/art-dev}
cd "$SRC" && rm -rf /tmp/d && VITE_ARTIFACT=1 VITE_REAL=1 VITE_TEST=1 npx vite build --outDir /tmp/d >/tmp/build.log 2>&1 || { tail -20 /tmp/build.log; exit 1; }
python3 /home/claude/inline.py /tmp/d "$OUT/index.html"
grep -o 'pglite-[A-Za-z0-9_-]*\.wasm' "$OUT/index.html" | sort -u; grep -c 'assets/' "$OUT/index.html" || true
