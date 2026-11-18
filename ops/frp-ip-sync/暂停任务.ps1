#requires -Version 5.1
#requires -RunAsAdministrator
$ErrorActionPreference='Stop';$p='C:\ProgramData\MMJ-FRP安全组同步\配置.json';$c=Get-Content -LiteralPath $p -Raw -Encoding UTF8|ConvertFrom-Json;$c.AutoWrite=$false;$c|ConvertTo-Json|Set-Content -LiteralPath $p -Encoding UTF8
Disable-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步'|Out-Null
Write-Output '已关闭自动写入并禁用后续触发；不强杀正在回读的请求，不停止FRP。'
