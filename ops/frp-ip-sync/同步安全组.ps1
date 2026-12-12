#requires -Version 5.1
[CmdletBinding()]param([switch]$只读)
$ErrorActionPreference='Stop';Import-Module (Join-Path $PSScriptRoot '同步公共模块.psm1') -Force
$root=Get-MMJRoot;$result=[ordered]@{时间=[DateTimeOffset]::Now.ToString('o');身份=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;会话=[Diagnostics.Process]::GetCurrentProcess().SessionId;成功=$false;发生更新=$false;官方RequestId=@();模式='只读检测';原因='';公网IP=$null;云端当前来源=$null}
$mutex=[Threading.Mutex]::new($false,'Global\MMJ_FRP_SG_IP_SYNC');$held=$false;$stateFile=Join-Path $root '状态\运行状态.json';$state=$null
try{
 if($PSScriptRoot -cne (Join-Path $root '程序') -or $result.身份 -cne 'S-1-5-18'){throw '正式同步仅允许运行受保护安装目录中的SYSTEM任务'}
 $held=$mutex.WaitOne(0);if(-not $held){exit 0}
 $cfg=Get-Content -LiteralPath (Join-Path $root '配置.json') -Raw -Encoding UTF8|ConvertFrom-Json
 $state=Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8|ConvertFrom-Json
 # 使用同一SYSTEM身份CurrentUser DPAPI跨进程复核；没有真实密钥也可验证运行环境。
 Add-Type -AssemblyName System.Security;$canary=Join-Path $root '私密\SYSTEM读取验证.dpapi'
 if(-not(Test-Path -LiteralPath $canary)){[IO.File]::WriteAllBytes($canary,[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes('MMJ-FRP-SYSTEM-ONLY'),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))}
 $probe=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($canary),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);if([Text.Encoding]::UTF8.GetString($probe) -cne 'MMJ-FRP-SYSTEM-ONLY'){throw 'SYSTEM凭据解密环境异常'};$result['SYSTEM_DPAPI可用']=$true
 $detected=Get-MMJStableIP;$result.公网IP=$detected.IP;$result['出口']=$detected.Route;$result['两源']=$detected.Sources
 $credential=Read-MMJCredential
 if(-not $credential){$result.原因='尚未配置专用RAM凭据；只检测、不改云端';$result['上次人工核实来源']=$cfg.LastVerifiedSource;$result['需要处理']=($detected.IP+'/32' -cne $cfg.LastVerifiedSource);$result.成功=$true}
 else{
  $cloud=Invoke-MMJCloud DescribeSecurityGroupAttribute $credential;$result.官方RequestId+=@($cloud.RequestId);$rules=Get-MMJRuleSet $cloud
  if(-not(Test-Path -LiteralPath (Join-Path $root '基线.json'))){$result.原因='已完成云端只读查询；尚未确认完整规则基线与RAM权限，不启用写入';$result['云端只读规则']=$rules;$result.成功=$true}
  else{
   $baseline=Get-Content -LiteralPath (Join-Path $root '基线.json') -Raw -Encoding UTF8|ConvertFrom-Json
   $plan=Get-MMJPlan $rules $detected.IP $baseline.OtherHash $baseline.TargetHash;$result.云端当前来源=$plan.Old
   if($plan.Old -cne $state.LastSource -and (-not $state.Pending -or $plan.Old -cne $state.Pending.New)){throw '目标来源与已确认状态不一致，存在未知人工变更'}
   if($state.ManualReviewRequired){throw '已有安全异常待人工核对，停止自动同步'}
   if(-not $plan.Change){$result.原因='公网IP未变化，未调用修改API';$result.成功=$true}
   elseif($只读 -or -not $cfg.AutoWrite -or -not $cfg.PermissionVerified){$result.原因='检测到IP变化，写入门禁尚未开启';$result['预期变更']=@{规则ID=(Get-MMJTarget).SecurityGroupRuleId;原来源=$plan.Old;新来源=$plan.New};$result['需要处理']=$true;$result.成功=$true}
   else{
    if(-not $cfg.PermissionEvidenceSHA256 -or -not(Test-Path -LiteralPath (Join-Path $root '权限验证证据.json')) -or (Get-FileHash -LiteralPath (Join-Path $root '权限验证证据.json')).Hash -ine $cfg.PermissionEvidenceSHA256){throw 'RAM权限验证证据缺失或发生变化'}
    $proof=Get-Content -LiteralPath (Join-Path $root '权限验证证据.json') -Raw -Encoding UTF8|ConvertFrom-Json;if($proof.凭据指纹 -cne (Get-MMJHash $credential.AccessKeyId)){throw 'RAM凭据已轮换，必须重新验证权限'}
    if($state.LastUpdate -and ([DateTimeOffset]::Now-[DateTimeOffset]::Parse($state.LastUpdate)).TotalMinutes -lt 30){throw '30分钟内再次变更公网IP，停止写入并告警'}
    if($state.Pending -and $state.Pending.ClientToken -cne $plan.ClientToken){throw '存在未确认的旧更新任务，停止重复写入'}
    # 二次查云端，防止在本次采样/判断期间覆盖人工变化。
    $again=Invoke-MMJCloud DescribeSecurityGroupAttribute $credential;$result.官方RequestId+=@($again.RequestId);$fresh=Get-MMJPlan (Get-MMJRuleSet $again) $detected.IP $baseline.OtherHash $baseline.TargetHash
    if($fresh.Old -cne $plan.Old){throw '提交前规则来源发生并发变更'}
    if(-not $state.Pending){$state.Pending=[pscustomobject]@{ClientToken=$plan.ClientToken;Old=$plan.Old;New=$plan.New;Attempts=0}}
    $state.Pending.Attempts++;Write-MMJJson $stateFile $state
    if($state.Pending.Attempts -gt 3){throw '同一变更超过3次尝试，停止自动写入'}
    $write=Invoke-MMJCloud ModifySecurityGroupRule $credential $plan;$result.官方RequestId+=@($write.RequestId)
    $verify=Invoke-MMJCloud DescribeSecurityGroupAttribute $credential;$result.官方RequestId+=@($verify.RequestId);$after=Get-MMJPlan (Get-MMJRuleSet $verify) $detected.IP $baseline.OtherHash $baseline.TargetHash
    if($after.Change){throw '更新后回读来源不匹配'}
    $state.Pending=$null;$state.LastUpdate=[DateTimeOffset]::Now.ToString('o');$state.LastSource=$after.New;Write-MMJJson $stateFile $state
    $result.发生更新=$true;$result.模式='已验证权限自动同步';$result.云端当前来源=$after.New;$result.原因='来源更新回读完成，开始公网健康检查';Write-MMJLog $result
    $connected=$false;for($i=0;$i -lt 3;$i++){if((Get-MMJRoute).FRPConnected){$connected=$true;break};Start-Sleep -Seconds 5};if(-not $connected){$healthError=[Exception]::new('规则已正确更新，但FRP尚未自动恢复；不再重复修改规则');$healthError.Data['MMJHealthCheckOnly']=$true;throw $healthError}
    $result['公网健康']=Test-MMJPublicHealth;$result.成功=$true;$result.原因='指定规则来源更新并回读确认，FRP和公网正常'
   }
  }
 }
 if($state.Pending -and $result.云端当前来源 -ceq $state.Pending.New){$result['公网健康']=Test-MMJPublicHealth;$state.LastUpdate=[DateTimeOffset]::Now.ToString('o');$state.LastSource=$state.Pending.New;$state.Pending=$null;$result['上次未决请求已回读确认']=$true}
 if($result.成功){$state.ConsecutiveFailures=0}else{$state.ConsecutiveFailures++}
}catch{
 $result.成功=$false;$result.原因=$_.Exception.Message;if($_.Exception.Data['RequestId']){$result.官方RequestId+=@($_.Exception.Data['RequestId'])}
 if($_.Exception.Data['IPSample']){$result['失败采样']=$_.Exception.Data['IPSample']|ConvertFrom-Json}
 if($state){$state.ConsecutiveFailures++;if($_.Exception.Data['MMJHealthCheckOnly'] -ne $true -and $result.原因 -match '规则|并发|权限验证|30分钟|未确认的旧|超过3次'){$state.ManualReviewRequired=$true}}
}finally{
 if($held){
  $result['连续失败']=if($state){$state.ConsecutiveFailures}else{1};$result['待人工核对']=if($state){$state.ManualReviewRequired}else{$true};$result['结束']=[DateTimeOffset]::Now.ToString('o')
  if($state){Write-MMJJson $stateFile $state};Write-MMJLog $result
  $warning=(-not $result.成功 -or ($result.Contains('需要处理') -and $result.需要处理) -or $result.原因 -match '尚未|未配置')
  if($warning -and $state){$key=Get-MMJHash ($result.原因+'|'+(Get-Date -Format yyyyMMddHH));if($key -cne $state.LastAlert){try{Write-EventLog -LogName Application -Source 'MMJ-FRP-IP同步' -EventId 17443 -EntryType Warning -Message (($result|ConvertTo-Json -Depth 8 -Compress))}catch{};$state.LastAlert=$key;Write-MMJJson $stateFile $state}}
  $mutex.ReleaseMutex()
 };$mutex.Dispose()
}
if(-not $result.成功){exit 1}
