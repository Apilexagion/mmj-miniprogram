#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]param()
$ErrorActionPreference='Stop';$root='C:\ProgramData\MMJ-FRP安全组同步';$task='MMJ-FRP-公网IPv4同步';$principal='S-1-5-18';$program=Join-Path $root '程序';$logs=Join-Path $root '日志'
function Protect-Directory([string]$Path,[bool]$AllowRead){
 if(Test-Path -LiteralPath $Path){if((Get-Item -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw '拒绝链接目录'}}else{New-Item -ItemType Directory -Path $Path|Out-Null}
 $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetAccessRuleProtection($true,$false)
 foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
 if($AllowRead){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow'))};Set-Acl -LiteralPath $Path -AclObject $acl
}
$existing=Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
if($existing -and (($existing.Actions.Arguments -join '') -notlike '*C:\ProgramData\MMJ-FRP安全组同步\程序\同步安全组.ps1*' -or $existing.Principal.UserId -notin @('SYSTEM','S-1-5-18'))){throw '同名任务与本项目安装不一致，停止覆盖'}
if($existing -and $existing.State -eq 'Running'){throw '任务正在运行，不覆盖程序'}
Protect-Directory $root $true;foreach($d in @($program,$logs,(Join-Path $root '状态'))){Protect-Directory $d $true};Protect-Directory (Join-Path $root '私密') $false
if(Test-Path -LiteralPath (Join-Path $program '同步安全组.ps1')){$backup=Join-Path $root ('状态\安装前版本_'+(Get-Date -Format yyyyMMdd_HHmmss));New-Item -ItemType Directory -Path $backup|Out-Null;Copy-Item -LiteralPath $program -Destination $backup -Recurse;Copy-Item -LiteralPath (Join-Path $root '配置.json') -Destination $backup}
foreach($f in Get-ChildItem -LiteralPath $PSScriptRoot -File|Where-Object {$_.Extension -in @('.ps1','.psm1','.json','.md')}){Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $program $f.Name) -Force}
if(-not(Test-Path -LiteralPath (Join-Path $root '配置.json'))){[IO.File]::WriteAllText((Join-Path $root '配置.json'),'{"AutoWrite":false,"PermissionVerified":false,"PermissionEvidenceSHA256":"","LastVerifiedSource":"118.116.108.188/32"}',[Text.UTF8Encoding]::new($false))}
$cfg=Get-Content -LiteralPath (Join-Path $root '配置.json') -Raw -Encoding UTF8|ConvertFrom-Json;$cfg.AutoWrite=$false;$cfg.PermissionVerified=$false;$cfg|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root '配置.json') -Encoding UTF8
if(-not(Test-Path -LiteralPath (Join-Path $root '状态\运行状态.json'))){[IO.File]::WriteAllText((Join-Path $root '状态\运行状态.json'),'{"ConsecutiveFailures":0,"ManualReviewRequired":false,"Pending":null,"LastUpdate":null,"LastSource":"118.116.108.188/32","LastAlert":""}',[Text.UTF8Encoding]::new($false))}
if(-not[Diagnostics.EventLog]::SourceExists('MMJ-FRP-IP同步')){New-EventLog -LogName Application -Source 'MMJ-FRP-IP同步'}
$action=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "C:\ProgramData\MMJ-FRP安全组同步\程序\同步安全组.ps1"' -WorkingDirectory $program
$boot=New-ScheduledTaskTrigger -AtStartup;$boot.Delay='PT30S'
$periodic=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2)
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 110) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$identity=New-ScheduledTaskPrincipal -UserId $principal -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $task -Action $action -Trigger @($boot,$periodic) -Settings $settings -Principal $identity -Description '仅指定FRP规则IPv4同步；开机+每2分钟；默认只读，权限和凭据未验证绝不写云端。' -Force|Out-Null
$scheduler=New-Object -ComObject Schedule.Service;$scheduler.Connect();$registered=$scheduler.GetFolder('\').GetTask($task);$registered.SetSecurityDescriptor('D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GR;;;BU)',0)
Export-ScheduledTask -TaskName $task|Set-Content -LiteralPath (Join-Path $root '状态\计划任务.xml') -Encoding UTF8
Get-ChildItem -LiteralPath $program -File|ForEach-Object {[pscustomobject]@{文件=$_.Name;SHA256=(Get-FileHash -LiteralPath $_.FullName).Hash}}|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $root '状态\安装源码摘要.json') -Encoding UTF8
Start-ScheduledTask -TaskName $task
@{成功=$true;任务=$task;模式='默认只读';时间=[DateTimeOffset]::Now.ToString('o');身份='SYSTEM';周期='PT2M';开机触发=$true;安装者=[Security.Principal.WindowsIdentity]::GetCurrent().Name}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root '状态\安装回执.json') -Encoding UTF8
Write-Output 'MMJ专用任务已安装：SYSTEM，开机后及每2分钟检查，默认自动写入关闭；未配置云权限或凭据。'
