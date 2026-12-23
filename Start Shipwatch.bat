@echo off
cd /d "%~dp0"
title Shipwatch
set PY=
where py >nul 2>nul && set PY=py
if not defined PY for %%P in ("%USERPROFILE%\anaconda3" "%USERPROFILE%\miniconda3" "C:\ProgramData\anaconda3" "C:\ProgramData\miniconda3") do if exist "%%~P\python.exe" if not defined PY set PY="%%~P\python.exe"
if not defined PY python --version >nul 2>nul && set PY=python
if not defined PY (
  echo Python was not found. Install it from python.org, then double-click this file again.
  pause
  exit /b 1
)
%PY% serve.py
pause
