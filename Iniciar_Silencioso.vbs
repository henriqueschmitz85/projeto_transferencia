Set WshShell = CreateObject("WScript.Shell")
pasta = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
WshShell.Run chr(34) & pasta & "\Manter_Servidor_Ativo.bat" & chr(34), 0, False
WshShell.Run "http://localhost:3045"
