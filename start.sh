#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  echo "Dependency belum terpasang. Jalankan: npm install"
  exit 1
fi
[ -f .env ] || cp .env.example .env
npm start
