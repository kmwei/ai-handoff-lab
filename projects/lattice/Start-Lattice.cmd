@echo off
setlocal
pushd "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Lattice requires Node.js 22.12 or newer.
  pause
  exit /b 1
)
if not exist "node_modules\typescript\lib\typescript.js" (
  call npm install --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node scripts\desktop.mjs "%~1"
if errorlevel 1 pause
popd
