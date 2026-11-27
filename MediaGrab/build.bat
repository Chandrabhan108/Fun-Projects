@echo off
rem Builds a standalone app in dist\MediaGrab\ (no Python needed on the target PC).
cd /d "%~dp0"
if not exist .venv call setup.bat
.venv\Scripts\python.exe -m pip install -U pyinstaller -r requirements.txt || (pause & exit /b 1)
.venv\Scripts\python.exe tools\make_icon.py
.venv\Scripts\python.exe tools\collect_bin.py || (pause & exit /b 1)
.venv\Scripts\python.exe -m PyInstaller --noconfirm --clean --windowed --name MediaGrab ^
  --icon assets\icon.ico ^
  --add-data "assets;assets" ^
  --add-data "build\bin;bin" ^
  --add-data "mediagrab\web;mediagrab\web" ^
  --collect-all webview ^
  --collect-data yt_dlp_ejs ^
  --collect-submodules gallery_dl ^
  --collect-submodules yt_dlp ^
  main.py || (pause & exit /b 1)
echo.
echo Built: dist\MediaGrab\MediaGrab.exe
pause
