@echo off
title Katha Chat Server
cd /d "%~dp0"
echo Checking requirements...
python -c "import aiohttp" 2>nul
if errorlevel 1 (
    echo Installing aiohttp...
    pip install -r requirements.txt
)
echo Starting Katha Chat at http://localhost:8080 ...
start "" http://localhost:8080
python server.py
pause
