@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PYTHONUTF8=1"

python -c "import sys; sys.exit(sys.version_info < (3, 12))" >nul 2>&1
if not errorlevel 1 (
    set "GOMOKU_PYTHON=python"
) else (
    py -3.12 -V >nul 2>&1
    if not errorlevel 1 set "GOMOKU_PYTHON=py -3.12"
)
if not defined GOMOKU_PYTHON (
    echo Python 3.12 or later is required. Add python.exe to PATH or install the Python launcher.
    goto failed
)
%GOMOKU_PYTHON% -c "import aiohttp" >nul 2>&1
if errorlevel 1 (
    echo Missing or broken dependency. Run:
    echo   %GOMOKU_PYTHON% -m pip install -r requirements.txt
    goto failed
)

%GOMOKU_PYTHON% -B -m gomoku --with-bots --open-browser %*
if errorlevel 1 goto failed
popd
exit /b 0

:failed
popd
pause
exit /b 1
