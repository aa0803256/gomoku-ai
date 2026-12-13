@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
set "GOMOKU_PYTHON="
set "GOMOKU_FALLBACK="

if exist ".venv\Scripts\python.exe" call :probe ".venv\Scripts\python.exe"
if defined GOMOKU_PYTHON goto ready

for /f "delims=" %%P in ('where python 2^>nul') do (
    if not defined GOMOKU_PYTHON call :probe "%%~P"
)
if defined GOMOKU_PYTHON goto ready

py -3.12 -V >nul 2>&1
if not errorlevel 1 call :probe py -3.12
if defined GOMOKU_PYTHON goto ready

py -3 -V >nul 2>&1
if not errorlevel 1 call :probe py -3
if defined GOMOKU_PYTHON goto ready

if defined GOMOKU_FALLBACK (
    echo Missing or broken dependency. Run:
    echo   %GOMOKU_FALLBACK% -m pip install -r requirements.txt
    goto failed
)

echo Python 3.12 or later is required. Add python.exe to PATH or install the Python launcher.
goto failed

:ready
%GOMOKU_PYTHON% -B -m gomoku --with-bots --open-browser %*
if errorlevel 1 goto failed
popd
exit /b 0

:probe
if "%~2"=="" (
    set "CANDIDATE="%~1""
) else (
    set "CANDIDATE=%~1 %~2"
)
%CANDIDATE% -c "import sys; sys.exit(sys.version_info < (3, 12))" >nul 2>&1
if errorlevel 1 exit /b 0
if not defined GOMOKU_FALLBACK set "GOMOKU_FALLBACK=%CANDIDATE%"
%CANDIDATE% -c "import aiohttp" >nul 2>&1
if not errorlevel 1 set "GOMOKU_PYTHON=%CANDIDATE%"
exit /b 0

:failed
popd
pause
exit /b 1
