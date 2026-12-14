# Installed and run by the MSI as SYSTEM. It prepares the camera companion for
# the user who is signed in and starts it in that user's session, so the capture
# page opens on the desktop that owns the camera. It does not touch the
# MeshCentral agent.
param(
    [Parameter(Mandatory = $true)][string]$Dir,
    [string]$TaskName = "Client Connect Camera Agent"
)

$ErrorActionPreference = "Stop"

$node   = Join-Path $Dir "node.exe"
$agent  = Join-Path $Dir "camera-agent.ts"
$config = Join-Path $Dir "camera-agent.json"
$vbs    = Join-Path $Dir "camera-agent.vbs"
foreach ($file in @($node, $agent, $config, $vbs)) {
    if (-not (Test-Path $file)) { throw "Missing $file" }
}

$configDir = Join-Path $env:ProgramData "ClientConnect"
New-Item -ItemType Directory -Force -Path $configDir | Out-Null
Copy-Item -Force $config (Join-Path $configDir "camera-agent.json")

# The signed-in user runs the companion and generates its device secret here.
# Keep this folder, and the copy of the config in Program Files, owner-only.
$user = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName
$owner = if ($user) { $user } else { "BUILTIN\Users" }
function Restrict-ToOwner([string]$Path) {
    try {
        $acl = Get-Acl -Path $Path
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($who in @($owner, "SYSTEM")) {
            $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
                $who, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")
            $acl.AddAccessRule($rule)
        }
        Set-Acl -Path $Path -AclObject $acl
    } catch {
        # A restrictive ACL is best-effort; the install must still succeed.
    }
}
Restrict-ToOwner $configDir
try { Restrict-ToOwner $config } catch { }

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}

$wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
if ($user) {
    # Run at logon in this user's interactive session and start it now. wscript
    # launches the companion with no console window.
    $action = New-ScheduledTaskAction -Execute $wscript -Argument "//B `"$vbs`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
} else {
    # No interactive user (for example a machine being imaged). A Startup entry
    # starts the companion at the next logon instead.
    $startup = Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\StartUp"
    New-Item -ItemType Directory -Force -Path $startup | Out-Null
    $launcher = Join-Path $startup "Client Connect Camera.vbs"
    Set-Content -Path $launcher -Encoding ASCII -Value @(
        'CreateObject("WScript.Shell").Run """' + $vbs + '""", 0, False'
    )
}
