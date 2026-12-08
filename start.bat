@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

echo ==================================================
echo   Discord Shotcaller Voice Relay - Localhost Start
echo ==================================================

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found on PATH. Install Node.js 22+ / 26+ and try again.
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    copy /Y ".env.example" ".env" >nul
    echo [INFO] Created .env from .env.example. Edit .env to set custom passwords or OAuth keys.
  )
)

if not exist "backend\node_modules" (
  echo [INFO] Installing backend dependencies...
  call npm --prefix backend install
  if errorlevel 1 exit /b 1
)

if not exist "frontend\node_modules" (
  echo [INFO] Installing frontend dependencies...
  call npm --prefix frontend install
  if errorlevel 1 exit /b 1
)

if not exist "backend\dist\index.js" (
  echo [INFO] Building backend TypeScript...
  call npm --prefix backend run build
  if errorlevel 1 exit /b 1
)

if not exist "frontend\dist\index.html" (
  echo [INFO] Building frontend production bundle...
  call npm --prefix frontend run build
  if errorlevel 1 exit /b 1
)

echo [INFO] Initializing SQLite database...
call npm --prefix backend run db:init
if errorlevel 1 exit /b 1

if exist "backend\data\.pids.txt" (
  echo [INFO] Existing PID file found. Stopping prior instance first...
  call "%~dp0stop.bat"
)

echo [INFO] Starting Backend on http://127.0.0.1:3001 and Frontend on http://localhost:5173 ...
powershell -NoProfile -Command ^
  "$root = (Get-Location).Path;" ^
  "$b = Start-Process -FilePath 'node' -ArgumentList 'dist/index.js' -WorkingDirectory (Join-Path $root 'backend') -WindowStyle Hidden -PassThru;" ^
  "$f = Start-Process -FilePath 'node' -ArgumentList 'node_modules/vite/bin/vite.js', 'preview', '--host', 'localhost', '--port', '5173', '--strictPort' -WorkingDirectory (Join-Path $root 'frontend') -WindowStyle Hidden -PassThru;" ^
  "@($b.Id, $f.Id) | Set-Content -Path (Join-Path $root 'backend\data\.pids.txt');" ^
  "Start-Sleep -Seconds 3"

echo [OK] Backend API: http://127.0.0.1:3001/api/health
echo [OK] Dashboard UI: http://localhost:5173

set "OPEN_BROWSER=N"
if /I "%~1"=="--open" (
  set "OPEN_BROWSER=Y"
) else if /I "%~1"=="--no-open" (
  set "OPEN_BROWSER=N"
) else (
  set /p OPEN_BROWSER="Open dashboard in default browser now? [y/N]: "
)

if /I "%OPEN_BROWSER%"=="Y" (
  start "" "http://localhost:5173"
)

echo [INFO] Run stop.bat to stop both services cleanly.
endlocal
