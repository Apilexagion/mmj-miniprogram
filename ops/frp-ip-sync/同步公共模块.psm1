#requires -Version 5.1
Set-StrictMode -Version 2
$ErrorActionPreference='Stop'
$script:Root='C:\ProgramData\MMJ-FRP安全组同步'
$script:Target=[ordered]@{RegionId='cn-chengdu';SecurityGroupId='sg-2vcbxaw5izcch3wx0362';SecurityGroupRuleId='sgr-2vcb7pbdxydqpkd4auwx';EcsIP='47.109.102.198';Port=17443}
function Get-MMJTarget { return [pscustomobject]$script:Target }
function Get-MMJRoot {return $script:Root}
function Get-MMJHash([string]$Text){$s=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($s.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-','').ToLowerInvariant()}finally{$s.Dispose()}}
function Write-MMJJson([string]$Path,$Value){$tmp=$Path+'.'+[Guid]::NewGuid().ToString('N')+'.tmp';[IO.File]::WriteAllText($tmp,($Value|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false));Move-Item -LiteralPath $tmp -Destination $Path -Force}
function Test-MMJPublicIPv4([string]$IP){
 if($IP -cnotmatch '^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$'){return $false}
 $v=@($IP.Split('.')|ForEach-Object {[int]$_});if(@($v|Where-Object {$_ -gt 255}).Count){return $false}
 $a=$v[0];$b=$v[1];$c=$v[2]
 if($a -in @(0,10,127) -or $a -ge 224 -or ($a -eq 100 -and $b -ge 64 -and $b -le 127) -or ($a -eq 169 -and $b -eq 254) -or ($a -eq 172 -and $b -ge 16 -and $b -le 31) -or ($a -eq 192 -and $b -eq 168) -or ($a -eq 192 -and $b -eq 0) -or ($a -eq 192 -and $b -eq 88 -and $c -eq 99) -or ($a -eq 198 -and $b -in @(18,19)) -or ($a -eq 198 -and $b -eq 51 -and $c -eq 100) -or ($a -eq 203 -and $b -eq 0 -and $c -eq 113)){return $false};return $true
}
function Get-MMJRoute {
 $route=@(Find-NetRoute -RemoteIPAddress $script:Target.EcsIP -ErrorAction Stop)
 $source=@($route|Where-Object {$_.PSObject.Properties['IPAddress'] -and $_.IPAddress})
 if($source.Count -ne 1){throw '无法唯一确定FRP出口网卡'}
 $est=@(Get-NetTCPConnection -RemoteAddress $script:Target.EcsIP -RemotePort $script:Target.Port -ErrorAction SilentlyContinue|Where-Object State -eq Established)
 if(@($est|Where-Object LocalAddress -ne $source[0].IPAddress).Count){throw 'FRP实际连接与检测出口网卡不一致'}
 return @{LocalAddress=[string]$source[0].IPAddress;InterfaceIndex=[int]$source[0].InterfaceIndex;FRPConnected=($est.Count -gt 0)}
}
function Invoke-MMJIPSample($Route){
 $result=@();foreach($url in @('https://myip.ipip.net','https://checkip.amazonaws.com')){
  # 不使用系统代理，绑定与FRP选路相同的本机IPv4；不降低TLS校验。
  if($Route.LocalAddress -notmatch '^(?:\d{1,3}\.){3}\d{1,3}$'){throw '出口绑定地址无效'}
  # 不依赖SYSTEM会话的OEM代码页。中文响应必须从重定向原始输出明确按UTF-8解码。
  $psi=[Diagnostics.ProcessStartInfo]::new();$psi.FileName="$env:SystemRoot\System32\curl.exe";$psi.Arguments='-4 --noproxy "*" --interface '+$Route.LocalAddress+' --connect-timeout 4 --max-time 8 --max-filesize 4096 --fail --silent --show-error '+$url
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true;$psi.StandardOutputEncoding=[Text.UTF8Encoding]::new($false);$psi.StandardErrorEncoding=[Text.UTF8Encoding]::new($false)
  $proc=[Diagnostics.Process]::new();$proc.StartInfo=$psi
  try{if(-not $proc.Start()){throw '公网IPv4查询进程未启动'};$stdout=$proc.StandardOutput.ReadToEndAsync();$stderr=$proc.StandardError.ReadToEndAsync();if(-not $proc.WaitForExit(10000)){$proc.Kill();throw '公网IPv4查询超时'};$out=$stdout.GetAwaiter().GetResult();$null=$stderr.GetAwaiter().GetResult();if($proc.ExitCode -ne 0 -or $out.Length -gt 4096){throw '公网IPv4查询失败'}}finally{$proc.Dispose()}
  $matches=[regex]::Matches($out,'(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])');if($matches.Count -ne 1 -or -not(Test-MMJPublicIPv4 $matches[0].Value)){throw '公网IPv4查询结果无效'};$result+=@{来源=$url;IPv4=$matches[0].Value}
 };if($result[0].IPv4 -cne $result[1].IPv4){$e=[Exception]::new('两个公网IPv4来源不一致');$e.Data['IPSample']=(ConvertTo-Json -InputObject @($result) -Depth 4 -Compress);throw $e};return @{IP=$result[0].IPv4;Sources=$result}
}
function Get-MMJStableIP {
 $route=Get-MMJRoute;$first=Invoke-MMJIPSample $route;Start-Sleep -Seconds 8;$route2=Get-MMJRoute
 if($route.LocalAddress -cne $route2.LocalAddress -or $route.InterfaceIndex -ne $route2.InterfaceIndex){throw '采样期间FRP出口选路变化'}
 $second=Invoke-MMJIPSample $route2;if($first.IP -cne $second.IP){throw '再次采样公网IPv4不稳定'}
 return @{IP=$first.IP;Route=$route2;Sources=$second.Sources}
}
function Convert-MMJRule($Rule){
 $r=[ordered]@{};foreach($key in @('SecurityGroupRuleId','Direction','IpProtocol','PortRange','Policy','Priority','SourceCidrIp','Ipv6SourceCidrIp','SourceGroupId','SourceGroupOwnerId','SourcePrefixListId','SourcePortRange','DestCidrIp','Ipv6DestCidrIp','NicType','Description','PortRangeListId')){if($Rule.PSObject.Properties[$key]){$r[$key]=[string]$Rule.$key}else{$r[$key]=''}}
 # 阿里云返回的协议和允许策略枚举可能使用大写；仅规范化这两个枚举，其他字段保持原值。
 $r.IpProtocol=($r.IpProtocol).ToLowerInvariant();$r.Policy=($r.Policy).ToLowerInvariant()
 return [pscustomobject]$r
}
function Get-MMJRuleSet($Response){
 if(-not $Response.PSObject.Properties['Permissions'] -or -not $Response.Permissions.PSObject.Properties['Permission']){throw '云端未返回规则集合'}
 return @($Response.Permissions.Permission|ForEach-Object {Convert-MMJRule $_}|Sort-Object SecurityGroupRuleId)
}
function Get-MMJPlan($Rules,[string]$NewIP,[string]$ExpectedOtherHash,[string]$ExpectedTargetHash=''){
 if(-not(Test-MMJPublicIPv4 $NewIP)){throw '拒绝非公网IPv4'}
 $in=@($Rules|Where-Object Direction -eq 'ingress');if($in.Count -ne 14){throw '入方向规则数量偏离14条基线'}
 $t=@($Rules|Where-Object SecurityGroupRuleId -ceq $script:Target.SecurityGroupRuleId)
 $samePort=@($in|Where-Object {$_.IpProtocol -eq 'tcp' -and $_.PortRange -eq '17443/17443'})
 if($t.Count -ne 1 -or $samePort.Count -ne 1){throw 'FRP规则缺失或重复'};$t=$t[0]
 if($t.Direction -cne 'ingress' -or $t.IpProtocol -cne 'tcp' -or $t.PortRange -cne '17443/17443' -or $t.Policy -cne 'accept' -or $t.Priority -cne '1' -or $t.SourceCidrIp -notmatch '^(.+)/32$' -or -not(Test-MMJPublicIPv4 ($t.SourceCidrIp -replace '/32$',''))){throw '目标FRP规则属性异常'}
 $targetCopy=Convert-MMJRule $t;$targetCopy.SourceCidrIp='';$targetHash=Get-MMJHash ($targetCopy|ConvertTo-Json -Compress)
 $other=@($Rules|Where-Object SecurityGroupRuleId -cne $script:Target.SecurityGroupRuleId);$otherHash=Get-MMJHash (ConvertTo-Json -InputObject $other -Depth 8 -Compress)
 if($ExpectedOtherHash -and $otherHash -cne $ExpectedOtherHash){throw '其他安全组规则摘要变化，停止同步'}
 if($ExpectedTargetHash -and $targetHash -cne $ExpectedTargetHash){throw '目标规则出现未知人工修改'}
 $new=$NewIP+'/32';$token=Get-MMJHash ($script:Target.SecurityGroupRuleId+'|'+$t.SourceCidrIp+'|'+$new)
 return [pscustomobject]@{Change=($new -cne $t.SourceCidrIp);Old=$t.SourceCidrIp;New=$new;OtherHash=$otherHash;TargetHash=$targetHash;ClientToken=$token;Target=$t}
}
function Read-MMJCredential {
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18'){throw '仅SYSTEM任务身份可以解密运行凭据'}
 $file=Join-Path $script:Root '私密\凭据.dpapi';if(-not(Test-Path -LiteralPath $file)){return $null}
 Add-Type -AssemblyName System.Security
 $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 try{return ([Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json)}finally{[Array]::Clear($bytes,0,$bytes.Length)}
}
function Get-MMJSignature($Parameters,[string]$Secret){
 $names=[string[]]@($Parameters.Keys);[Array]::Sort($names,[StringComparer]::Ordinal)
 $pairs=@($names|ForEach-Object {[Uri]::EscapeDataString($_)+'='+[Uri]::EscapeDataString([string]$Parameters[$_])});$canonical=$pairs -join '&'
 $h=[Security.Cryptography.HMACSHA1]::new([Text.Encoding]::UTF8.GetBytes($Secret+'&'))
 try{$signature=[Convert]::ToBase64String($h.ComputeHash([Text.Encoding]::UTF8.GetBytes('POST&%2F&'+[Uri]::EscapeDataString($canonical))))}finally{$h.Dispose()}
 return $canonical+'&Signature='+[Uri]::EscapeDataString($signature)
}
function Invoke-MMJCloud([ValidateSet('DescribeSecurityGroupAttribute','ModifySecurityGroupRule')][string]$Action,$Credential,$Plan=$null){
 if(-not $Credential){throw '缺少专用RAM凭据'}
 $p=@{Action=$Action;Format='JSON';Version='2014-05-26';RegionId=$script:Target.RegionId;SecurityGroupId=$script:Target.SecurityGroupId;AccessKeyId=$Credential.AccessKeyId;SignatureMethod='HMAC-SHA1';SignatureVersion='1.0';Timestamp=[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ');SignatureNonce=[Guid]::NewGuid().ToString('N')}
 if($Action -eq 'ModifySecurityGroupRule'){
  if(-not $Plan -or -not(Test-MMJPublicIPv4 ($Plan.New -replace '/32$','')) -or $Plan.New -notmatch '/32$'){throw '同步计划不合法'}
  $p.SecurityGroupRuleId=$script:Target.SecurityGroupRuleId;$p.SourceCidrIp=$Plan.New;$p.ClientToken=$Plan.ClientToken
  # 不提交协议/端口/策略/优先级等字段，不允许通用API调用。
 }
 Add-Type -AssemblyName System.Net.Http
 $handler=[Net.Http.HttpClientHandler]::new();$handler.UseProxy=$false;$handler.AllowAutoRedirect=$false;$client=[Net.Http.HttpClient]::new($handler);$client.Timeout=[TimeSpan]::FromSeconds(12)
 try{
  $body=[Net.Http.StringContent]::new((Get-MMJSignature $p $Credential.AccessKeySecret),[Text.Encoding]::UTF8,'application/x-www-form-urlencoded')
  try{$res=$client.PostAsync('https://ecs.aliyuncs.com/',$body).GetAwaiter().GetResult();$text=$res.Content.ReadAsStringAsync().GetAwaiter().GetResult();$json=$text|ConvertFrom-Json}catch{throw '阿里云API网络或响应异常'}
  if(-not $res.IsSuccessStatusCode -or $json.PSObject.Properties['Code']){ $code=if($json.PSObject.Properties['Code']){[string]$json.Code}else{[string][int]$res.StatusCode};$e=[Exception]::new('阿里云API拒绝：'+($code -replace '[^A-Za-z0-9._-]',''));if($json.PSObject.Properties['RequestId']){$e.Data['RequestId']=$json.RequestId};throw $e }
  return $json
 }finally{$client.Dispose();$handler.Dispose()}
}
function Write-MMJLog($Record){
 $dir=Join-Path $script:Root '日志';$day=Get-Date -Format yyyyMMdd;$file=Join-Path $dir ('运行_'+$day+'.jsonl')
 if((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -ge 10MB){$file=Join-Path $dir ('运行_'+$day+'_'+[Guid]::NewGuid().ToString('N')+'.jsonl')}
 [IO.File]::AppendAllText($file,(($Record|ConvertTo-Json -Depth 12 -Compress)+[Environment]::NewLine),[Text.UTF8Encoding]::new($false))
 Write-MMJJson (Join-Path $dir '最近结果.json') $Record
 foreach($f in @(Get-ChildItem -LiteralPath $dir -Filter '运行_*.jsonl'|Where-Object LastWriteTime -lt (Get-Date).AddDays(-30))){Remove-Item -LiteralPath $f.FullName}
}
function Test-MMJPublicHealth {
 Add-Type -AssemblyName System.Net.Http;$h=[Net.Http.HttpClientHandler]::new();$h.UseProxy=$false;$h.AllowAutoRedirect=$false;$client=[Net.Http.HttpClient]::new($h);$client.Timeout=[TimeSpan]::FromSeconds(8);$rows=@()
 try{
  foreach($base in @('https://api-test.mmjai.cn','https://esa-api-test.media.mmjai.cn')){
   $r=$client.GetAsync($base+'/api/v1/health/ready').GetAwaiter().GetResult();if([int]$r.StatusCode -ne 200){throw '公网API未恢复'}
   $j=$r.Content.ReadAsStringAsync().GetAwaiter().GetResult()|ConvertFrom-Json;if($j.data.status -cne 'ready'){throw '公网API未就绪'}
   $home=$client.GetAsync($base+'/api/v1/home?schema=2').GetAwaiter().GetResult();if([int]$home.StatusCode -ne 200){throw '首页读取失败'}
   $plans=$client.GetAsync($base+'/api/v1/contents/plans?page=1&pageSize=1').GetAwaiter().GetResult();if([int]$plans.StatusCode -ne 200){throw '公开方案读取失败'}
   $data=$plans.Content.ReadAsStringAsync().GetAwaiter().GetResult()|ConvertFrom-Json
   if(@($data.data.items).Count){$p=$data.data.items[0];$detail=$client.GetAsync($base+'/api/v1/contents/plans/'+$p.id).GetAwaiter().GetResult();$d=$detail.Content.ReadAsStringAsync().GetAwaiter().GetResult()|ConvertFrom-Json
    if($d.data.cover -and $d.data.cover.url -match '^/api/v1/media/[1-9]\d*/content\?ownerType=plan&ownerId=[1-9]\d*$'){$image=$client.GetAsync($base+$d.data.cover.url).GetAwaiter().GetResult();if([int]$image.StatusCode -ne 200 -or $image.Content.Headers.ContentType.MediaType -notlike 'image/*'){throw '公开封面读取失败'}}
    $full=$client.GetAsync($base+'/api/v1/contents/plans/'+$p.id+'/full').GetAwaiter().GetResult();if([int]$full.StatusCode -notin @(401,403)){throw '完整方案鉴权异常'}
    $rangeRequest=[Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get,$base+'/api/v1/media/2/content?ownerType=plan&ownerId=1');$rangeRequest.Headers.Range=[Net.Http.Headers.RangeHeaderValue]::new(0,15)
    $private=$client.SendAsync($rangeRequest,[Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult();try{if([int]$private.StatusCode -notin @(401,403,404)){throw '私有媒体Range鉴权异常'}}finally{$private.Dispose();$rangeRequest.Dispose()}
   };$rows+=@{地址=$base;就绪=$true;公开封面及完整方案拒绝=$true}
  };return $rows
 }finally{$client.Dispose();$h.Dispose()}
}
Export-ModuleMember -Function *-MMJ*
