@echo off
setlocal
cd /d "%~dp0"

echo Stopping Discord Shotcaller Voice Relay services...

if exist "backend\data\.pids.txt" (
  for /f "usebackq delims=" %%P in ("backend\data\.pids.txt") do (
    if not "%%P"=="" (
      taskkill /PID %%P /T /F >nul 2>nul
    )
  )
  del /Q "backend\data\.pids.txt" >nul 2>nul
  echo [OK] Tracked backend and frontend processes stopped.
) else (
  echo [INFO] No PID file found at backend\data\.pids.txt. Checking localhost listeners on ports 3001 and 5173...
  powershell -NoProfile -Command ^
    "Get-NetTCPConnection -LocalPort 3001,5173 -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1') } | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
)

endlocal
