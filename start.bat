@echo off
cd /d "%~dp0"
title Silence Timer (local)
python whisper_server.py --open
pause
