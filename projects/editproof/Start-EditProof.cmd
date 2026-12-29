@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "PYTHONHOME="
set "PYTHONPATH="
if exist ".venv\Scripts\python.exe" goto launch
echo Creating the EditProof Python 3.13 environment...
py -3.13 -V >nul 2>&1
if errorlevel 1 goto fallback
py -3.13 -m venv .venv
if errorlevel 1 goto failed
goto launch

:fallback
python -c "import sys; sys.exit(sys.version_info[:2] != (3, 13))" >nul 2>&1
if errorlevel 1 goto missing
python -m venv .venv
if errorlevel 1 goto failed

:launch
".venv\Scripts\python.exe" -m editproof.launch --setup --open
if errorlevel 1 goto failed
exit /b 0

:missing
echo Please install 64-bit Python 3.13 with the Python launcher or add it to PATH.
:failed
echo EditProof could not start. Please check the message above.
pause
exit /b 1
