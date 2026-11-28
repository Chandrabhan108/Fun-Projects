Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = appDir & "\node_modules\electron\dist\electron.exe"

shell.CurrentDirectory = appDir
Set env = shell.Environment("PROCESS")
env("ELECTRON_RUN_AS_NODE") = ""

If fso.FileExists(electronExe) Then
  shell.Run """" & electronExe & """ .", 0, False
Else
  shell.Run "cmd /c npm start", 0, False
End If
