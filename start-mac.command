#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org/ja の「Node.js®を入手」からインストールしてから、もう一度ダブルクリックしてください。"
  read -r -p "Enterキーで閉じます"; exit 1
fi
if [ ! -d node_modules ]; then
  echo "初回の準備をしています。1〜2分お待ちください..."
  npm install || { read -r -p "Enterキーで閉じます"; exit 1; }
fi
echo "アプリを起動します。このウィンドウは閉じないでください（閉じるとアプリが止まります）。"
(sleep 3; open http://localhost:8080/) &
npm start
