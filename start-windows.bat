@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。https://nodejs.org/ja の「Node.js®を入手」からインストールしてから、もう一度ダブルクリックしてください。
  pause
  exit /b 1
)
if not exist node_modules (
  echo 初回の準備をしています。1〜2分お待ちください...
  call npm install
  if errorlevel 1 ( pause & exit /b 1 )
)
echo.
echo アプリを起動します。この黒い画面は閉じないでください（閉じるとアプリが止まります）。
start "" cmd /c "timeout /t 3 >nul & start http://localhost:8080/"
call npm start
pause
