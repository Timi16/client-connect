' Starts the camera companion without a console window. It sits next to node.exe
' and camera-agent.ts, and the scheduled task runs it at logon in the user's
' session. The companion's output goes to a log for support, not to a window.
Option Explicit

Dim fso, shell, env, base, logFolder, logFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

base = fso.GetParentFolderName(WScript.ScriptFullName)
logFolder = shell.ExpandEnvironmentStrings("%ProgramData%") & "\ClientConnect"
If Not fso.FolderExists(logFolder) Then fso.CreateFolder logFolder
logFile = logFolder & "\camera-agent.log"

' Inherited by node.exe, which appends to this file itself.
Set env = shell.Environment("PROCESS")
env("CC_CAMERA_LOG") = logFile
shell.CurrentDirectory = base

shell.Run Q(base & "\node.exe") & " --experimental-strip-types " & Q(base & "\camera-agent.ts"), 0, False

' Wraps a path in double quotes.
Function Q(value)
    Q = """" & value & """"
End Function
