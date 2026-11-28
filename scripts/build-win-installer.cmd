@echo off
rem Build the Windows NSIS installer from this checkout.
rem   scripts\build-win-installer.cmd        packages + sidecar + installer
rem   scripts\build-win-installer.cmd gui    installer only (packages and sidecar already built)
rem Output: apps\kiki-gui\src-tauri\target\release\bundle\nsis\Kiki_<version>_x64-setup.exe
rem
rem vcvars64.bat must NOT be redirected (">nul" drops its PATH changes and cargo then
rem fails with: failed to find tool "cl.exe"), so its banner is left visible.
rem No parenthesised blocks here: the VS path contains "(x86)" and its ")" would end them.
setlocal

set "VCVARS=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
if not exist "%VCVARS%" goto novs
call "%VCVARS%"
where cl >nul 2>&1
if errorlevel 1 goto nocl

set "NODE_OPTIONS=--max-old-space-size=8192"
cd /d "%~dp0.."

if /i "%~1"=="gui" goto gui
call pnpm run build:packages
if errorlevel 1 exit /b 1
call pnpm -C apps/kimi-code run build:native:sea
if errorlevel 1 exit /b 1
:gui
call pnpm -C apps/kiki-gui run desktop:build
if errorlevel 1 exit /b 1

echo [build-win-installer] done
dir /b "apps\kiki-gui\src-tauri\target\release\bundle\nsis\*_x64-setup.exe"
exit /b 0

:novs
echo [build-win-installer] VS 2022 BuildTools not found
exit /b 2

:nocl
echo [build-win-installer] cl.exe is still not on PATH after vcvars64.bat
exit /b 3
