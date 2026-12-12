#requires -Version 5.1
# 仅由管理员在核实唯一RAM策略、获得同来源无效果更新测试授权后触发一次。
$ErrorActionPreference='Stop';Import-Module (Join-Path $PSScriptRoot '同步公共模块.psm1') -Force;$root=Get-MMJRoot
$result=[ordered]@{时间=[DateTimeOffset]::Now.ToString('o');通过=$false;自动写入=$false;RequestIds=@();原因=''}
try{
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18' -or $PSScriptRoot -cne (Join-Path $root '程序')){throw '权限验证必须由已安装SYSTEM程序执行'}
 $consent=Get-Content -LiteralPath (Join-Path $root '私密\权限验证批准.json') -Raw -Encoding UTF8|ConvertFrom-Json
 if(-not $consent.唯一策略已核实 -or -not $consent.批准同来源测试 -or ([DateTimeOffset]::Now-[DateTimeOffset]::Parse($consent.时间)).TotalMinutes -gt 10){throw '缺少有效的唯一策略核对及本次测试批准'}
 $policyPath=Join-Path $PSScriptRoot '目标安全组最小RAM策略.json';$policy=Get-Content -LiteralPath $policyPath -Raw -Encoding UTF8|ConvertFrom-Json
 if(@($policy.Statement).Count -ne 1 -or $policy.Statement[0].Effect -cne 'Allow' -or $policy.Statement[0].Resource -cne 'acs:ecs:cn-chengdu:1924879153331498:securitygroup/sg-2vcbxaw5izcch3wx0362' -or ((@($policy.Statement[0].Action)|Sort-Object) -join ',') -cne 'ecs:DescribeSecurityGroupAttribute,ecs:ModifySecurityGroupRule'){throw '权限策略不符合唯一目标最小权限'}
 $credential=Read-MMJCredential;if(-not $credential){throw '尚未配置专用RAM凭据'}
 $sample=Get-MMJStableIP;$read=Invoke-MMJCloud DescribeSecurityGroupAttribute $credential;$result.RequestIds+=@($read.RequestId);$rules=Get-MMJRuleSet $read
 $plan=Get-MMJPlan $rules $sample.IP '';if($plan.Change){throw '本次只允许同来源无效果验证，当前IP与规则不一致'}
 $visible=Get-Content -LiteralPath (Join-Path $PSScriptRoot '云端初始规则可见基线.json') -Raw -Encoding UTF8|ConvertFrom-Json
 foreach($v in $visible){$r=@($rules|Where-Object SecurityGroupRuleId -ceq $v.SecurityGroupRuleId);if($r.Count -ne 1){throw '初始规则ID发生变化'};foreach($k in @('Direction','IpProtocol','PortRange','Policy','Priority','SourceCidrIp','Description')){if($r[0].$k -cne $v.$k){throw '初始可见规则基线发生变化'}}}
 # 验证窄Resource策略在真实接口能否生效；仅提交当前同一个来源，不改网络开放范围。
 $noOp=Invoke-MMJCloud ModifySecurityGroupRule $credential $plan;$result.RequestIds+=@($noOp.RequestId)
 $after=Invoke-MMJCloud DescribeSecurityGroupAttribute $credential;$result.RequestIds+=@($after.RequestId);$new=Get-MMJPlan (Get-MMJRuleSet $after) $sample.IP $plan.OtherHash $plan.TargetHash
 if($new.Change){throw '同来源验证回读不一致'}
 $result['Resource']=$policy.Statement[0].Resource;$result['唯一策略人工核对']=$true;$result['策略SHA256']=(Get-FileHash -LiteralPath $policyPath).Hash;$result['凭据指纹']=Get-MMJHash $credential.AccessKeyId;$result['目标读取通过']=$true;$result['同来源调用通过']=$true;$result['其他安全组写入测试']='未操作其他安全组；范围依据唯一已核对策略及目标接口实际接受该窄策略';$result.通过=$true
 Write-MMJJson (Join-Path $root '基线.json') @{OtherHash=$plan.OtherHash;TargetHash=$plan.TargetHash;时间=[DateTimeOffset]::Now.ToString('o');来源=$plan.Old}
 Write-MMJJson (Join-Path $root '权限验证证据.json') $result
 # 验证结果仅保存；启用仍需管理员明确调用启用脚本，避免验证等同于自动发布。
}catch{$result.原因=$_.Exception.Message;if($_.Exception.Data['RequestId']){$result.RequestIds+=@($_.Exception.Data['RequestId'])}}
finally{Write-MMJJson (Join-Path $root '日志\权限验证结果.json') $result;$p=Join-Path $root '私密\权限验证批准.json';if(Test-Path -LiteralPath $p){Remove-Item -LiteralPath $p -Force}}
if(-not $result.通过){exit 1}
