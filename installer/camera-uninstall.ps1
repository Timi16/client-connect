# Runs during uninstall/rollback. Removes the camera companion's task, its
# startup fallback, the running instance, and its ProgramData config. The MSI
# removes the program files themselves.
param(
    [string]$TaskName = "Client Connect Camera Agent"
)

$ErrorActionPreference = "SilentlyContinue"

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*camera-agent.ts*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$startup = Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\StartUp"
foreach ($name in @("Client Connect Camera.vbs", "Client Connect Camera.cmd")) {
    Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $startup $name)
}
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $env:ProgramData "ClientConnect\camera-agent.json")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $env:ProgramData "ClientConnect\camera-secret")
