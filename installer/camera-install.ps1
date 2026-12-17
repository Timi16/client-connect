# Run by the MSI as SYSTEM after the files are installed. Its only job is to
# start the companion programs right now, in the signed-in user's session,
# instead of waiting for the next logon. It is deliberately best-effort: the
# MSI also adds an HKLM Run entry, so the companions start at logon even when
# this script cannot. Every step is written to a log for support.
param(
    [Parameter(Mandatory = $true)][string]$Dir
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

Note "companion setup start (Dir=$Dir)"

try {
    # A previous version restricted this folder to one account. Restore normal
    # inheritance so every user who logs on can read the config and secret.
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
        Note "no signed-in user; the Run entries start the companions at next logon"
        exit 0
    }

    $wscript = Join-Path $env:SystemRoot "System32\wscript.exe"
    $companions = @(
        @{
            Label       = "camera"
            Launcher    = "camera-agent.vbs"
            TaskName    = "Client Connect Camera Agent"
            Description = "Starts the Client Connect camera companion now; it also starts at logon."
        },
        @{
            Label       = "remote-maintenance overlay"
            Launcher    = "overlay-agent.vbs"
            TaskName    = "Client Connect Overlay Agent"
            Description = "Starts the Client Connect remote-maintenance overlay companion now; it also starts at logon."
        }
    )

    foreach ($companion in $companions) {
        try {
            $vbs = Join-Path $Dir $companion.Launcher
            if (-not (Test-Path $vbs)) {
                Note "missing $vbs; skipping $($companion.Label) companion"
                continue
            }
            $action = New-ScheduledTaskAction -Execute $wscript -Argument "//B `"$vbs`""
            # No trigger: this task only starts the companion now. The Run entry
            # starts it at future logons, so there is never a duplicate copy.
            $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
            Register-ScheduledTask -TaskName $companion.TaskName -Action $action -Principal $principal -Force `
                -Description $companion.Description | Out-Null

            Start-ScheduledTask -TaskName $companion.TaskName -ErrorAction Stop
            Note "started the $($companion.Label) companion in $user's session"
        } catch {
            Note "could not start $($companion.Label) now: $($_.Exception.Message). The Run entry starts it at next logon."
        }
    }
} catch {
    Note "setup failed: $($_.Exception.Message). The Run entries start both companions at next logon."
}

exit 0
