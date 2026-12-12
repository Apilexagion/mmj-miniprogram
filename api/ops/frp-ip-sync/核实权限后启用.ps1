#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]param([switch]$已核实唯一策略并批准同来源测试,[switch]$启用已验证写入)
$ErrorActionPreference='Stop';Import-Module 'C:\ProgramData\MMJ-FRP安全组同步\程序\同步公共模块.psm1' -Force;$root=Get-MMJRoot
if($已核实唯一策略并批准同来源测试){
 $t=Get-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步';if($t.State -eq 'Running'){throw '等待检测任务完成后再进行权限验证'}
 Write-MMJJson (Join-Path $root '私密\权限验证批准.json') @{唯一策略已核实=$true;批准同来源测试=$true;时间=[DateTimeOffset]::Now.ToString('o')}
 $name='MMJ-FRP-最小权限一次验证';if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw '存在同名验证任务，先核对，不重复创建'}
 $a=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "C:\ProgramData\MMJ-FRP安全组同步\程序\验证最小权限.ps1"';$p=New-ScheduledTaskPrincipal -UserId SYSTEM -LogonType ServiceAccount -RunLevel Highest;$s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 100) -MultipleInstances IgnoreNew
 Register-ScheduledTask -TaskName $name -Action $a -Principal $p -Settings $s|Out-Null;Start-ScheduledTask -TaskName $name;Write-Output '同来源验证已启动；自动写入保持关闭，查看权限验证结果.json。'
}
elseif($启用已验证写入){
 $file=Join-Path $root '权限验证证据.json';$v=Get-Content -LiteralPath $file -Raw -Encoding UTF8|ConvertFrom-Json
 if(-not $v.通过 -or -not $v.目标读取通过 -or -not $v.同来源调用通过 -or -not $v.唯一策略人工核对 -or $v.Resource -cne 'acs:ecs:cn-chengdu:1924879153331498:securitygroup/sg-2vcbxaw5izcch3wx0362' -or @($v.RequestIds).Count -lt 3 -or $v.策略SHA256 -cne (Get-FileHash -LiteralPath (Join-Path $root '程序\目标安全组最小RAM策略.json')).Hash -or ([DateTimeOffset]::Now-[DateTimeOffset]::Parse($v.时间)).TotalHours -gt 24){throw '最小权限实证不足或已过期；拒绝开启自动写入'}
 $cfg=Get-Content -LiteralPath (Join-Path $root '配置.json') -Raw -Encoding UTF8|ConvertFrom-Json;$cfg.PermissionVerified=$true;$cfg.PermissionEvidenceSHA256=(Get-FileHash -LiteralPath $file).Hash;$cfg.AutoWrite=$true;Write-MMJJson (Join-Path $root '配置.json') $cfg
 Enable-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步'|Out-Null;Start-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步';Write-Output '仅已验证的指定规则自动写入已启用。'
}else{throw '必须明确选择本次同来源测试或启用已验证写入；默认不操作'}
