@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONNOUSERSITE=1"
set "BLENDER_USER_RESOURCES=%~dp0app\settings"
set "PY=%~dp0app\blender\5.3\python\bin\python.exe"
set "OUT=%~dp0test-result-%RANDOM%"
echo Model3D Offline Studio - stage 1 test. It takes 5 to 30 minutes. Please leave this window open.
"%PY%" -s "test\run_spike.py" "%~dp0." "test\start.blend" "test\original.mp4" p446f677a_t006-1 "%OUT%"
"%PY%" -s "test\show_result.py" "%OUT%"
if not defined NO_PAUSE pause
