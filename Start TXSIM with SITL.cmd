@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js ^(v22.18 or newer^) is required to run TXSIM.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm is required to run TXSIM.
  pause
  exit /b 1
)

if not exist "node_modules\.package-lock.json" (
  echo Installing dependencies...
  call npm ci
  if errorlevel 1 (
    echo Failed to install dependencies.
    pause
    exit /b 1
  )
)

node server/sitl-launcher.ts %*
if errorlevel 1 (
  echo.
  echo TXSIM SITL launcher exited with an error.
  pause
  exit /b 1
)
