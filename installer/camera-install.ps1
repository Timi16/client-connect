# Run by the MSI as SYSTEM after the files are installed. Its only job is to
# start the camera companion right now, in the signed-in user's session, instead
# of waiting for the next logon. It is deliberately best-effort: the MSI also
# puts a launcher in the all-users Startup folder, so the companion starts at
# logon even when this script cannot. Every step is written to a log for support.
param(
    [Parameter(Mandatory = $true)][string]$Dir,
    [string]$TaskName = "Client Connect Camera Agent"
)

$ErrorActionPreference = "Continue"
$log = Join-Path $env:ProgramData "ClientConnect\camera-install.log"

function Note([string]$Message) {
    try {
        "$(Get-Date -Format o) $Message" | Add-Content -Path $log -Encoding UTF8
    } catch {
        # A log failure must never affect the install.
    }
}

Note "camera setup start (Dir=$Dir)"

try {
    $vbs = Join-Path $Dir "camera-agent.vbs"
    if (-not (Test-Path $vbs)) { throw "Missing $vbs" }

    # A previous version restricted this folder to one account. Restore normal
    # inheritance so every user who logs on can read the config.
    $configDir = Join-Path $env:ProgramData "ClientConnect"
    try {
        $acl = Get-Acl -Path $configDir
        $acl.SetAccessRuleProtection($false, $false)
        Set-Acl -Path $configDir -AclObject $acl
        Note "restored inherited permissions on $configDir"
    } catch {
        Note "permission reset skipped: $($_.Exception.Message)"
    }

    $user = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName
    if (-not $user) {
        Note "no signed-in user; the Startup entry starts the companion at next logon"
        exit 0
    }

    $wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
    $action = New-ScheduledTaskAction -Execute $wscript -Argument "//B `"$vbs`""
    # No trigger: this task only starts the companion now. The Startup entry is
    # what starts it at future logons, so there is never a duplicate copy.
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Force `
        -Description "Starts the Client Connect camera companion now; it also starts from the Startup folder at logon." | Out-Null

    Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    Note "started the companion in $user's session"
} catch {
    Note "could not start now: $($_.Exception.Message). The Startup entry starts it at next logon."
}

exit 0
