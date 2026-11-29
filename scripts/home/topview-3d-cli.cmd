@echo off
@rem Topview Director: topview-3d-cli from the @HOME@ install (written by scripts/home/deploy.py).
setlocal
call "%~dp0..\app\topview-env.cmd"
"%TOPVIEW3D_PYTHON%" -m topview_3d_cli %*
exit /b %ERRORLEVEL%
