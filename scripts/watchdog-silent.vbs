' CSC & BC Apna Hisaab - 100% Invisible 24x7 Watchdog Launcher (Zero Console Flash)
' Task Scheduler direct powershell.exe chalane par har minute window flash hoti hai;
' wscript.exe GUI process hone ke karan koi console window kabhi nahi banti.
' Fast-path: Agar server pehle se healthy hai to PowerShell/CMD spawn kiye bina exit karo.
Option Explicit

Dim fso, sh, scriptDir, projDir, psExe, silentPs, supBat, psCmd, port
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
projDir = fso.GetParentFolderName(scriptDir)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = projDir

port = ReadEnvPort(projDir & "\.env", "4000")
If IsServerHealthy(port) Then
    WScript.Quit 0
End If

psExe = sh.ExpandEnvironmentStrings("%WINDIR%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
silentPs = scriptDir & "\silent-launch.ps1"
supBat = projDir & "\server-supervisor.bat"

If fso.FileExists(psExe) And fso.FileExists(silentPs) Then
    psCmd = """" & psExe & """ -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & silentPs & """ -ProjectDir """ & projDir & """ -Mode supervisor"
    On Error Resume Next
    sh.Run psCmd, 0, False
    On Error GoTo 0
ElseIf fso.FileExists(supBat) Then
    On Error Resume Next
    sh.Run "cmd.exe /d /s /c """"" & supBat & """""", 0, False
    On Error GoTo 0
End If

Function ReadEnvPort(envPath, defaultPort)
    Dim f, line, eqPos, k, v
    ReadEnvPort = defaultPort
    If Not fso.FileExists(envPath) Then Exit Function
    On Error Resume Next
    Set f = fso.OpenTextFile(envPath, 1, False)
    If Err.Number <> 0 Then Exit Function
    Do While Not f.AtEndOfStream
        line = Trim(f.ReadLine)
        If Left(line, 1) <> "#" And InStr(line, "=") > 0 Then
            eqPos = InStr(line, "=")
            k = UCase(Trim(Left(line, eqPos - 1)))
            If k = "PORT" Then
                v = Trim(Mid(line, eqPos + 1))
                If IsNumeric(v) Then
                    If CLng(v) > 0 And CLng(v) <= 65535 Then ReadEnvPort = CStr(CLng(v))
                End If
                Exit Do
            End If
        End If
    Loop
    f.Close
    On Error GoTo 0
End Function

Function IsServerHealthy(p)
    Dim http, body, statusCode
    IsServerHealthy = False
    On Error Resume Next
    Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
    If Err.Number <> 0 Then
        Err.Clear
        Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
    End If
    If Err.Number <> 0 Then Exit Function
    http.SetTimeouts 800, 800, 1200, 1200
    http.Open "GET", "http://127.0.0.1:" & p & "/api/health", False
    http.Send
    If Err.Number <> 0 Then Exit Function
    statusCode = CLng(http.Status)
    body = CStr(http.ResponseText)
    On Error GoTo 0
    If statusCode = 200 And InStr(1, body, """dbReady"":true", 1) > 0 Then
        IsServerHealthy = True
    ElseIf statusCode = 503 And InStr(1, body, """bootId""", 1) > 0 Then
        IsServerHealthy = True
    End If
End Function
