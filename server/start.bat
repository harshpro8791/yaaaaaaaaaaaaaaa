@echo off
title Habits licence server
cd /d "%~dp0"
echo Starting the licence server...  (keep this window open)
node index.mjs
echo.
echo Server stopped.
pause
