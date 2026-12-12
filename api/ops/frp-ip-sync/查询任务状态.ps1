#requires -Version 5.1
[CmdletBinding()]param([switch]$归档项目日志)
$ErrorActionPreference='Stop';$root='C:\ProgramData\MMJ-FRP安全组同步';$task=Get-ScheduledTask -TaskName 'MMJ-FRP-公网IPv4同步';$info=Get-ScheduledTaskInfo -TaskName $task.TaskName
$result=[ordered]@{任务=$task.TaskName;状态=[string]$task.State;身份=$task.Principal.UserId;登录类型=[string]$task.Principal.LogonType;启用=$task.Settings.Enabled;周期=@($task.Triggers|ForEach-Object {$_.Repetition.Interval});启动触发=@($task.Triggers|Where-Object {$_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger'}).Count;上次=$info.LastRunTime;结果=$info.LastTaskResult;下次=$info.NextRunTime;日志=(Join-Path $root '日志');配置=(Get-Content -LiteralPath (Join-Path $root '配置.json') -Raw -Encoding UTF8|ConvertFrom-Json)}
if(Test-Path -LiteralPath (Join-Path $root '日志\最近结果.json')){$result.最近结果=Get-Content -LiteralPath (Join-Path $root '日志\最近结果.json') -Raw -Encoding UTF8|ConvertFrom-Json}
$result|ConvertTo-Json -Depth 15
if($归档项目日志){
 # 在调用者权限下归档；SYSTEM任务不向可由开发用户替换的工程目录写文件。
 $d='F:\CODE\美美佳小程序\Codex_Work_Github\06_Logs\Phase7\FRP公网IP自动同步';New-Item -ItemType Directory -Force -Path $d|Out-Null
 foreach($f in @(Get-ChildItem -LiteralPath (Join-Path $root '日志') -File)){Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $d $f.Name) -Force};$result|ConvertTo-Json -Depth 15|Set-Content -LiteralPath (Join-Path $d '计划任务实际状态.json') -Encoding UTF8
}
