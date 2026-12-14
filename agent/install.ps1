# Installs the camera companion for the current user. Run in an elevated
# PowerShell prompt. The scheduled task runs at logon in the interactive
# session, so the capture page opens on the desktop that owns the camera.
param(
    [Parameter(Mandatory = $true)][string]$AppUrl,
    [Parameter(Mandatory = $true)][string]$InstallToken,
    [string]$NodePath = "node.exe",
    [string]$Destination = (Join-Path $env:ProgramFiles "Client Connect Camera"),
    [string]$TaskName = "Client Connect Camera Agent"
)

$ErrorActionPreference = "Stop"

if ($AppUrl -notmatch '^https?://') {
    throw "AppUrl must start with https:// (or http:// only for local testing)."
}

$node = Get-Command $NodePath -ErrorAction SilentlyContinue
if (-not $node) {
    throw "Node.js was not found. Install Node.js 22+ or pass -NodePath with the full path to node.exe."
}

$data = Join-Path $env:ProgramData "ClientConnect"
New-Item -ItemType Directory -Force -Path $data, $Destination | Out-Null

# The device secret identifies this computer's camera agent. Keep the folder
# readable only by the account that runs the task, not by every local user.
$identity = "$env:USERDOMAIN\$env:USERNAME"
$acl = Get-Acl -Path $data
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    $identity, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")
$acl.AddAccessRule($rule)
Set-Acl -Path $data -AclObject $acl

Copy-Item -Force (Join-Path $PSScriptRoot "camera-agent.ts") (Join-Path $Destination "camera-agent.ts")
Copy-Item -Force (Join-Path $PSScriptRoot "camera-agent.vbs") (Join-Path $Destination "camera-agent.vbs")

$config = [ordered]@{
    appUrl       = $AppUrl.TrimEnd('/')
    installToken = $InstallToken
} | ConvertTo-Json -Depth 3
Set-Content -Path (Join-Path $data "camera-agent.json") -Value $config -Encoding UTF8

$vbs = Join-Path $Destination "camera-agent.vbs"
$wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
$action = New-ScheduledTaskAction -Execute $wscript -Argument "//B `"$vbs`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$principal = New-ScheduledTaskPrincipal `
    -UserId "$env:USERDOMAIN\$env:USERNAME" `
    -LogonType Interactive `
    -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Description "Opens camera sessions that your Client Connect administrator starts." `
    -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName

Write-Host "Installed. Administrator-started camera sessions will open in your Windows session."
Write-Host "Config:  $data\camera-agent.json"
Write-Host "Secret:  $data\camera-secret"
