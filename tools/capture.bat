@echo off
setlocal

rem ── locate project root (one level up from tools/) ───────────────────────
set "TOOLS_DIR=%~dp0"
set "ROOT=%~dp0.."

rem ── load user config ──────────────────────────────────────────────────────
if not exist "%TOOLS_DIR%capture_config.bat" (
    echo ERROR: capture_config.bat not found.
    echo Copy and edit tools\capture_config.bat before running.
    exit /b 1
)
call "%TOOLS_DIR%capture_config.bat"

rem ── check token ───────────────────────────────────────────────────────────
if "%SCREEPS_TOKEN%"=="" (
    echo ERROR: SCREEPS_TOKEN is not set in capture_config.bat.
    exit /b 1
)
if "%SCREEPS_TOKEN%"=="PASTE_YOUR_TOKEN_HERE" (
    echo ERROR: Replace PASTE_YOUR_TOKEN_HERE with your actual token in capture_config.bat.
    exit /b 1
)

rem ── locate Python ─────────────────────────────────────────────────────────
set "VENV_PYTHON=%ROOT%\.mapper\.venv\Scripts\python.exe"
if not exist "%VENV_PYTHON%" (
    echo ERROR: .mapper\.venv not found.
    echo Run .mapper\setup_env.bat first to create the virtual environment.
    exit /b 1
)

rem ── build args from config ────────────────────────────────────────────────
set "ARGS=--shard %CAPTURE_SHARD% --room %CAPTURE_ROOM% --output %CAPTURE_OUTPUT%"
if not "%CAPTURE_ALLIES%"=="" (
    set "ARGS=%ARGS% --allies %CAPTURE_ALLIES%"
)

rem ── pass any extra args from command line (e.g. --no-compile --radius 3) ──
set "ARGS=%ARGS% %*"

rem ── run ───────────────────────────────────────────────────────────────────
echo.
echo  Screeps Capture
echo  Shard:  %CAPTURE_SHARD%
echo  Room:   %CAPTURE_ROOM%
echo  Output: %CAPTURE_OUTPUT%
echo.

set "PYTHONPATH=%ROOT%\.mapper\src;%TOOLS_DIR%;%PYTHONPATH%"
"%VENV_PYTHON%" "%TOOLS_DIR%screeps_capture.py" %ARGS%
set EXIT_CODE=%ERRORLEVEL%

endlocal & exit /b %EXIT_CODE%
