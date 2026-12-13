# Removes the camera companion task and its local files. It does not touch the
# MeshCentral agent or the dashboard record.
param(
    [string]$TaskName = "Client Connect Camera Agent",
    [string]$Destination = (Join-Path $env:ProgramFiles "Client Connect Camera")
)

$ErrorActionPreference = "Stop"

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Destination
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $env:ProgramData "ClientConnect\camera-agent.json")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $env:ProgramData "ClientConnect\camera-secret")

Write-Host "Removed the camera companion. Administrator-started camera sessions will not open on this computer."
