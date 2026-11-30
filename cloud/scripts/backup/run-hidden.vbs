' Runs a backup script with Node.js without opening a console window.
'   wscript run-hidden.vbs backup-agent.mjs
'   wscript run-hidden.vbs backup.mjs incremental
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
cloudDir = fso.GetParentFolderName(fso.GetParentFolderName(here))
sh.CurrentDirectory = cloudDir

cmd = "node """ & here & "\" & WScript.Arguments(0) & """"
For i = 1 To WScript.Arguments.Count - 1
    cmd = cmd & " """ & WScript.Arguments(i) & """"
Next
' 0 = hidden window; wait for incremental/full runs so Task Scheduler sees the exit code
If LCase(WScript.Arguments(0)) = "backup-agent.mjs" Then
    sh.Run cmd, 0, False
Else
    WScript.Quit sh.Run(cmd, 0, True)
End If
