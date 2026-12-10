# Run as the Windows user who paired the connector and opens the Tally company.
[CmdletBinding()]
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$name = 'Bhuleshwar Tally server - ' + $identity.User.Value
$exe = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\Bhuleshwar Local Agent.exe'))
$folder = Join-Path $env:LOCALAPPDATA 'Bhuleshwar Local Agent'
$marker = Join-Path $folder 'server-startup.enabled'

if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker }
    Write-Output 'Server startup removed. Open the connector to restore its normal startup preference.'
    return
}
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Run the installed copy of this script under resources\powershell.' }
if (Get-Process -Name 'Bhuleshwar Local Agent' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq (Get-Process -Id $PID).SessionId }) {
    throw 'Use Quit in the connector tray menu when idle, then rerun this script.'
}
$action = New-ScheduledTaskAction -Execute $exe -Argument '--hidden --server-startup' -WorkingDirectory (Split-Path $exe)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
New-Item -ItemType Directory -Force -Path $folder | Out-Null
New-Item -ItemType File -Force -Path $marker | Out-Null
Start-ScheduledTask -TaskName $name
Write-Output 'Server startup enabled for the paired user. Disconnecting Remote Desktop leaves the connector running.'
