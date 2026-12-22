@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。https://nodejs.org/ja の「Node.js®を入手」からインストールしてください。
  pause
  exit /b 1
)
echo アプリの黒い画面を閉じてから実行してください。データ（data フォルダ）はそのまま残ります。
echo.
node scripts\update.js
pause
