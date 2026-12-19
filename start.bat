@echo off
cd /d "%~dp0"
title LiveChallenge server (close this window to stop everything)
echo Starting Whisper + live stream helpers...
echo (Make sure Ollama is running, and start OBS when the page is up.)
echo.
python whisper_server.py --live --open
echo.
echo Server stopped.
pause
