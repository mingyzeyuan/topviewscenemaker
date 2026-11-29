@echo off
@rem Topview Director: start Topview Studio from @HOME@\app on 127.0.0.1:3002 (written by scripts/home/deploy.py).
@rem Studio runs in this window: closing it stops Studio.
setlocal
call "%~dp0app\topview-env.cmd"
title Topview Studio (@HOME@) - close this window to stop Studio
set "STUDIO=%TOPVIEW_HOME%\app\venv\Lib\site-packages\topview_3d_cli\_runtime\studio"
if not exist "%STUDIO%\server.js" (echo Topview is not deployed: %STUDIO%\server.js is missing & pause & exit /b 1)
netstat -ano | findstr /R /C:"127\.0\.0\.1:3002 .*LISTENING" >nul && (
  echo Port 3002 is already in use: another Studio is running. Close it first. & pause & exit /b 1)
set "PORT=3002"
set "HOSTNAME=127.0.0.1"
cd /d "%STUDIO%"
start "" /min cmd /c "timeout /t 5 /nobreak >nul & start "" http://127.0.0.1:3002/"
"%TOPVIEW3D_NODE%" "%STUDIO%\server.js"
