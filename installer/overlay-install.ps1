# Run by the MSI as SYSTEM after the files are installed. Its only job is to
# start the remote-maintenance OVERLAY companion right now, in the signed-in
# user's session, instead of waiting for the next logon. It is deliberately
# best-effort: the MSI also adds an HKLM Run entry (ClientConnectOverlay), so
# the overlay starts at logon even when this script cannot.
#
# This is intentionally separate from camera-install.ps1: the overlay must be
# able to start on its own, without depending on the camera companion.
param(
    [string]$Dir = ""
)

$ErrorActionPreference = "Continue"
$log = Join-Path $env:ProgramData "ClientConnect\overlay-install.log"

# Do not trust a quoted MSI argument: wixl has been observed to pass the path
# with a trailing quote, which breaks Join-Path. The script always lives in the
# companion folder, so use that as the authoritative path.
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if ($Dir) { $Dir = $Dir.Trim().Trim('"') }
if (-not $Dir -or -not (Test-Path -LiteralPath (Join-Path $Dir "overlay-agent.vbs"))) {
    $Dir = $scriptDir
}

function Note([string]$Message) {
    try {
        "$(Get-Date -Format o) $Message" | Add-Content -Path $log -Encoding UTF8
    } catch {
        # A log failure must never affect the install.
    }
}

Note "overlay companion setup start (Dir=$Dir)"

try {
    $user = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName
    if (-not $user) {
        Note "no signed-in user; the Run entry starts the overlay at next logon"
        exit 0
    }

    $wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
    $vbs = Join-Path $Dir "overlay-agent.vbs"
    if (-not (Test-Path $vbs)) {
        Note "missing $vbs; the Run entry starts the overlay at next logon"
        exit 0
    }

    $action = New-ScheduledTaskAction -Execute $wscript -Argument "//B `"$vbs`""
    # No trigger: this task only starts the companion now. The Run entry starts
    # it at future logons, so there is never a duplicate copy.
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    # Same task name camera-uninstall.ps1 already stops and unregisters.
    Register-ScheduledTask -TaskName "Client Connect Overlay Agent" -Action $action -Principal $principal -Force `
        -Description "Starts the Client Connect remote-maintenance overlay companion now; it also starts at logon." | Out-Null

    Start-ScheduledTask -TaskName "Client Connect Overlay Agent" -ErrorAction Stop
    Note "started the remote-maintenance overlay companion in $user's session"
} catch {
    Note "could not start the overlay companion now: $($_.Exception.Message). The Run entry starts it at next logon."
}

exit 0
