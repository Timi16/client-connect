# Runs during uninstall/rollback. Removes the companion tasks, their startup
# processes, and their ProgramData state. The MSI removes the program files and
# Run registry entries themselves.
param(
    [string]$TaskName = "Client Connect Camera Agent"
)

$ErrorActionPreference = "SilentlyContinue"

foreach ($name in @($TaskName, "Client Connect Overlay Agent")) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
}

Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
        $_.CommandLine -like "*camera-agent.ts*" -or
        $_.CommandLine -like "*overlay-agent.ts*" -or
        $_.CommandLine -like "*overlay-window.ps1*"
    } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$data = Join-Path $env:ProgramData "ClientConnect"
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "camera-agent.json")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "camera-secret")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "overlay-lease")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "overlay-ready")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "overlay-end-request")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "overlay-agent.log")
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $data "overlay.log")
