function install(app, wxApi) {
  const state = app.miniProgramUpdate = { phase: 'checking', hasUpdate: null, ready: false, failed: false, manualRequested: false, promptOpen: false };
  const toast = title => { if (typeof wxApi.showToast === 'function') wxApi.showToast({ title, icon: 'none' }); };
  let manager;
  try { if (typeof wxApi.getUpdateManager === 'function') manager = wxApi.getUpdateManager(); } catch (_) {}
  if (!manager) {
    state.phase = 'unavailable';
    app.requestManualUpdate = () => {
      if (state.promptOpen) return false;
      if (typeof wxApi.showModal !== 'function') { toast('更新提示暂不可用，请重新打开小程序'); return false; }
      state.promptOpen = true;
      wxApi.showModal({
        content: '即将加载最新版小程序，是否继续?', confirmText: '确认', cancelText: '取消',
        success(result) { state.promptOpen = false; if (result && result.confirm) toast('当前微信版本暂不支持更新'); },
        fail() { state.promptOpen = false; toast('更新提示暂未显示'); }
      });
      return true;
    };
    return state;
  }
  const applyReadyUpdate = () => {
    if (!state.ready || !state.manualRequested) return false;
    state.manualRequested = false;
    state.phase = 'applying';
    try { manager.applyUpdate(); return true; }
    catch (_) { state.phase = 'ready'; toast('暂时无法应用更新，请重新打开小程序'); return false; }
  };
  if (typeof manager.onCheckForUpdate === 'function') manager.onCheckForUpdate(result => {
    state.hasUpdate = !!(result && result.hasUpdate);
    state.phase = state.ready ? 'ready' : state.hasUpdate ? 'downloading' : 'latest';
    if (!state.hasUpdate && !state.ready && state.manualRequested) {
      state.manualRequested = false;
      toast('当前没有可应用的新版本');
    }
  });
  if (typeof manager.onUpdateReady === 'function') manager.onUpdateReady(() => {
    state.ready = true; state.failed = false; state.hasUpdate = true; state.phase = 'ready';
    applyReadyUpdate();
  });
  if (typeof manager.onUpdateFailed === 'function') manager.onUpdateFailed(() => {
    state.ready = false; state.failed = true; state.phase = 'failed';
    if (state.manualRequested) { state.manualRequested = false; toast('新版下载失败，请检查网络后重试'); }
  });
  app.requestManualUpdate = () => {
    if (state.promptOpen) return false;
    // 已确认无新版或下载失败时如实反馈，不再弹确认框假装可以强制检查。
    if (state.phase === 'latest') { toast('当前没有可应用的新版本'); return false; }
    if (state.phase === 'failed') { toast('新版下载失败，请重新打开小程序后重试'); return false; }
    if (typeof wxApi.showModal !== 'function') { toast('更新提示暂不可用，请重新打开小程序'); return false; }
    state.promptOpen = true;
    wxApi.showModal({
      content: '即将加载最新版小程序，是否继续?', confirmText: '确认', cancelText: '取消',
      success(result) {
        state.promptOpen = false;
        if (!result || !result.confirm) return;
        state.manualRequested = true;
        if (state.ready) { applyReadyUpdate(); return; }
        if (state.phase === 'latest') { state.manualRequested = false; toast('当前没有可应用的新版本'); return; }
        if (state.phase === 'failed') { state.manualRequested = false; toast('新版下载失败，请重新打开小程序后重试'); return; }
        if (state.phase === 'unavailable') { state.manualRequested = false; toast('当前微信版本暂不支持更新'); return; }
        toast(state.phase === 'checking' ? '正在检查最新版，准备完成后将自动更新' : '新版正在下载，完成后将自动更新');
      },
      fail() { state.promptOpen = false; toast('更新提示暂未显示'); }
    });
    return true;
  };
  return state;
}
module.exports = { install };
