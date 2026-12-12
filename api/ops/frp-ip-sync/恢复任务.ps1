#requires -Version 5.1
#requires -RunAsAdministrator
$ErrorActionPreference='Stop';Enable-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步'|Out-Null;Start-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步'
Write-Output '已恢复检查任务；不会自动开启写入门禁。'
