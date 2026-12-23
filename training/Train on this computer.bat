@echo off
setlocal
cd /d "%~dp0"
title Shipwatch training
if exist env\ready.txt goto run
echo Setting up. This happens once and downloads about 3 GB.
set CONDA=
for %%P in ("%USERPROFILE%\anaconda3" "%USERPROFILE%\miniconda3" "C:\ProgramData\anaconda3" "C:\ProgramData\miniconda3" "C:\ProgramData\Anaconda3") do if exist "%%~P\Scripts\conda.exe" if not defined CONDA set "CONDA=%%~P\Scripts\conda.exe"
if exist env\python.exe goto packages
if exist env\Scripts\python.exe goto packages
if defined CONDA (
  "%CONDA%" create -y -p "%~dp0env" --override-channels -c conda-forge python=3.11 pip || goto failed
) else (
  py -3.11 -m venv env 2>nul || py -3.12 -m venv env 2>nul || py -3.10 -m venv env 2>nul || goto nopython
)
:packages
call :findpython
"%PY%" -m pip install --upgrade pip
"%PY%" -m pip install torch==2.7.1 --index-url https://download.pytorch.org/whl/cu118 || goto failed
"%PY%" -m pip install "numpy<2.3" opencv-python-headless onnx || goto failed
echo ok> env\ready.txt
:run
call :findpython
"%PY%" -u train.py %*
echo.
pause
exit /b
:findpython
set "PY=%~dp0env\python.exe"
if not exist "%PY%" set "PY=%~dp0env\Scripts\python.exe"
exit /b
:nopython
echo Python was not found. Install Python 3.11 from python.org, then double-click this file again.
pause
exit /b 1
:failed
echo Setup stopped. Check the internet connection and free disk space, then double-click this file again.
pause
exit /b 1
