@echo off
rem Launches the player operational surface's Tkinter GUI
rem (tools/player_gui.py). Stdlib-only script, no virtual environment
rem needed (unlike capture.bat's DataMapper dependency) -- any Python on
rem PATH works.
rem
rem Token: SCREEPS_TOKEN env var if set, else falls back to parsing
rem tools/capture_config.bat (see tools/token_source.py) -- same source
rem the capture pipeline already uses, nothing new to configure.
rem
rem Usage:
rem   remote-control.bat [room] [--shard shard1]
rem   e.g. remote-control.bat W23S24

setlocal
set "TOOLS_DIR=%~dp0"

python "%TOOLS_DIR%player_gui.py" %*
set EXIT_CODE=%ERRORLEVEL%

endlocal & exit /b %EXIT_CODE%
