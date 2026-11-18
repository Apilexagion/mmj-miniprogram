#requires -Version 5.1
#requires -RunAsAdministrator
# 只由用户亲自输入；不通过聊天、参数、环境变量或明文文件传递秘密。
$ErrorActionPreference='Stop';$root='C:\ProgramData\MMJ-FRP安全组同步';$program=Join-Path $root '程序';$task='MMJ-FRP-凭据一次封装';$staging=Join-Path $root '私密\待封装.dpapi'
if(-not(Test-Path -LiteralPath (Join-Path $program '封装SYSTEM凭据.ps1'))){throw '请先完成受保护任务安装'}
$cfg=Get-Content -LiteralPath (Join-Path $root '配置.json') -Raw -Encoding UTF8|ConvertFrom-Json;$cfg.AutoWrite=$false;$cfg.PermissionVerified=$false;$cfg|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root '配置.json') -Encoding UTF8
Write-Host '仅录入专用RAM用户AccessKey，禁止使用主账号密钥。不会启用自动写入。'
$key=Read-Host '专用AccessKey ID' -AsSecureString;$secret=Read-Host '专用AccessKey Secret' -AsSecureString
function Reveal($v){$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($v);try{return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}}
try{
 $plain=[Text.Encoding]::UTF8.GetBytes((@{AccessKeyId=(Reveal $key);AccessKeySecret=(Reveal $secret)}|ConvertTo-Json -Compress));Add-Type -AssemblyName System.Security
 try{[IO.File]::WriteAllBytes($staging,[Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::LocalMachine))}finally{[Array]::Clear($plain,0,$plain.Length)}
 $a=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "C:\ProgramData\MMJ-FRP安全组同步\程序\封装SYSTEM凭据.ps1"'
 $p=New-ScheduledTaskPrincipal -UserId SYSTEM -LogonType ServiceAccount -RunLevel Highest;$s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 40) -MultipleInstances IgnoreNew
 if(Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue){throw '已有凭据封装任务，请先核对，禁止重复覆盖'}
 Register-ScheduledTask -TaskName $task -Action $a -Principal $p -Settings $s|Out-Null;Start-ScheduledTask -TaskName $task
 $until=(Get-Date).AddSeconds(45);do{Start-Sleep -Seconds 1;$t=Get-ScheduledTask -TaskName $task;$info=Get-ScheduledTaskInfo -TaskName $task}while(($t.State -eq 'Running' -or $info.LastRunTime.Year -lt 2020) -and (Get-Date) -lt $until)
 if($t.State -eq 'Running' -or $info.LastTaskResult -ne 0){throw '凭据封装任务失败或超时；自动写入仍关闭'}
 Get-Content -LiteralPath (Join-Path $root '私密\凭据录入结果.json') -Encoding UTF8
 Unregister-ScheduledTask -TaskName $task -Confirm:$false
 Start-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步'
}finally{$key.Dispose();$secret.Dispose();if(Test-Path -LiteralPath $staging){Remove-Item -LiteralPath $staging -Force}}
