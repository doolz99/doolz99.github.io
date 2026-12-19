@echo off
cd /d "%~dp0"
title LiveChallenge stage (close this window to take the stage offline)
python stage_server.py
echo.
echo Stage stopped.
pause
