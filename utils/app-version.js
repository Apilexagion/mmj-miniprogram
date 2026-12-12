function getAppVersion(wxApi) {
  try {
    const info = wxApi.getAccountInfoSync();
    const miniProgram = info && info.miniProgram || {};
    const version = miniProgram.version;
    if (typeof version === 'string' && version.trim()) return 'v' + version.trim().replace(/^v/i, '');
    if (miniProgram.envVersion === 'develop') return '开发版';
    if (miniProgram.envVersion === 'trial') return '体验版';
    if (miniProgram.envVersion === 'release') return '正式版';
  } catch (_) {}
  return '版本信息不可用';
}
module.exports = { getAppVersion };
