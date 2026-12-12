#requires -Version 5.1
$ErrorActionPreference='Stop';$root='C:\ProgramData\MMJ-FRP安全组同步';$staging=Join-Path $root '私密\待封装.dpapi';$done=Join-Path $root '私密\凭据录入结果.json'
try{
 if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18' -or $PSScriptRoot -cne (Join-Path $root '程序')){throw '只能由已安装的SYSTEM辅助任务运行'}
 Add-Type -AssemblyName System.Security
 $plain=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($staging),$null,[Security.Cryptography.DataProtectionScope]::LocalMachine)
 try{
  $value=[Text.Encoding]::UTF8.GetString($plain)|ConvertFrom-Json;if($value.AccessKeyId -notmatch '^LTAI[A-Za-z0-9]{8,64}$' -or $value.AccessKeySecret -notmatch '^[A-Za-z0-9]{20,128}$'){throw '密钥格式不合法'}
  $cipher=[Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);$verify=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  if([Convert]::ToBase64String($verify) -cne [Convert]::ToBase64String($plain)){throw 'SYSTEM凭据封装验证失败'}
  [IO.File]::WriteAllBytes((Join-Path $root '私密\凭据.dpapi'),$cipher);[Array]::Clear($verify,0,$verify.Length)
 }finally{[Array]::Clear($plain,0,$plain.Length)}
 [IO.File]::WriteAllText($done,'{"成功":true,"身份":"S-1-5-18","保护":"DPAPI CurrentUser","自动写入":false}',[Text.UTF8Encoding]::new($true))
}catch{[IO.File]::WriteAllText($done,'{"成功":false,"原因":"凭据录入失败；未启用写入"}',[Text.UTF8Encoding]::new($true));exit 1}
finally{if(Test-Path -LiteralPath $staging){Remove-Item -LiteralPath $staging -Force}}
