@echo off
rem Runs when Client Connect is uninstalled, after the agent's own uninstaller.
rem If that one failed, this still ends remote access and removes what is left.
set NAME=clientconnectagent
set SYS=%SystemRoot%\System32
"%SYS%\sc.exe" query %NAME% >nul 2>&1
if errorlevel 1 goto files
"%SYS%\sc.exe" stop %NAME% >nul 2>&1
"%SYS%\ping.exe" -n 6 127.0.0.1 >nul
"%SYS%\sc.exe" delete %NAME% >nul 2>&1
"%SYS%\taskkill.exe" /f /im ClientConnect.exe >nul 2>&1
"%SYS%\ping.exe" -n 2 127.0.0.1 >nul
:files
"%SYS%\reg.exe" delete "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\%NAME%" /f >nul 2>&1
rem Camera companion safety net: task, all-users startup launcher, and config.
"%SYS%\schtasks.exe" /delete /tn "Client Connect Camera Agent" /f >nul 2>&1
del /f /q "%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp\Client Connect Camera.vbs" >nul 2>&1
del /f /q "%ProgramData%\Microsoft\Windows\Start Menu\Programs\StartUp\Client Connect Camera.cmd" >nul 2>&1
del /f /q "%ProgramData%\ClientConnect\camera-agent.json" >nul 2>&1
del /f /q "%ProgramData%\ClientConnect\camera-secret" >nul 2>&1
rd /s /q "%~dp0..\%NAME%" >nul 2>&1
exit /b 0
