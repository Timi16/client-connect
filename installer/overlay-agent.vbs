' Starts the remote-maintenance overlay companion without a console window. It
' sits next to node.exe and overlay-agent.ts. The companion starts at logon and
' polls the server; the overlay window itself is only shown while an authorized
' remote support session is active.
Option Explicit

Dim fso, shell, env, base, logFolder, logFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

base = fso.GetParentFolderName(WScript.ScriptFullName)
logFolder = shell.ExpandEnvironmentStrings("%ProgramData%") & "\ClientConnect"
If Not fso.FolderExists(logFolder) Then fso.CreateFolder logFolder
logFile = logFolder & "\overlay-agent.log"

' Inherited by node.exe, which appends to this file itself.
Set env = shell.Environment("PROCESS")
env("CC_OVERLAY_LOG") = logFile
shell.CurrentDirectory = base

shell.Run Q(base & "\node.exe") & " --experimental-strip-types " & Q(base & "\overlay-agent.ts"), 0, False

' Wraps a path in double quotes.
Function Q(value)
    Q = """" & value & """"
End Function
