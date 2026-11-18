#requires -Version 5.1
$ErrorActionPreference='Stop';Import-Module (Join-Path $PSScriptRoot '同步公共模块.psm1') -Force
try{Get-MMJStableIP|ConvertTo-Json -Depth 5}catch{Write-Error $_.Exception.Message;exit 1}
