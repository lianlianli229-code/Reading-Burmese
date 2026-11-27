@echo off
setlocal
title DaVinci Myanmar Subtitle TTS
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js was not found in PATH.
    echo Please install Node.js LTS from https://nodejs.org/ and try again.
    pause
    exit /b 1
)

if not exist "node_modules\msedge-tts\package.json" (
    echo [INFO] Installing dependencies ^(msedge-tts^)...
    call npm install --ignore-scripts --no-fund --no-audit
    if errorlevel 1 (
        echo [ERROR] Failed to install dependencies. Please check network connection.
        pause
        exit /b 1
    )
)

echo [INFO] Starting DaVinci Myanmar Subtitle TTS Reader...
node "src\main.mjs"
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [ERROR] Program exited abnormally ^(code %EXIT_CODE%^).
    pause
)

exit /b %EXIT_CODE%
