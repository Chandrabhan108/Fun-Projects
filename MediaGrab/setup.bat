@echo off
rem One-time setup: creates a private Python environment and installs everything MediaGrab needs.
cd /d "%~dp0"
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
if not exist .venv (
  echo Creating environment...
  %PY% -m venv .venv || (echo Python 3.10+ is required: https://www.python.org/downloads/ & pause & exit /b 1)
)
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -U -r requirements.txt || (pause & exit /b 1)
echo Preparing ffmpeg...
.venv\Scripts\python.exe -c "import static_ffmpeg; static_ffmpeg.add_paths()"
echo.
echo Done. Start MediaGrab with run.bat
pause
