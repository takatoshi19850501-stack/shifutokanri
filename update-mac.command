#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org/ja の「Node.js®を入手」からインストールしてください。"
  read -r -p "Enterキーで閉じます"; exit 1
fi
echo "アプリのウィンドウを閉じてから実行してください。データ（data フォルダ）はそのまま残ります。"
echo
node scripts/update.js
read -r -p "Enterキーで閉じます"
