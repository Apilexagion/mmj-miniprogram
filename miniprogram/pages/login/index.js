const auth = require('../../utils/auth');
const designAccess = require('../../utils/design-access');

Page({
  data: { mode: 'choice', redirect: 'plans', reason: '', loginName: '', password: '', busy: false, error: '', loginNameError: '', passwordError: '' },
  onLoad(options = {}) {
    const redirect = typeof options.redirect === 'string' ? options.redirect : 'plans';
    const reason = options.reason === 'expired' ? 'expired' : '';
    this.setData({
      redirect,
      reason,
      mode: options.mode === 'password' || reason === 'expired' ? 'password' : 'choice',
      error: reason === 'expired' ? '登录已失效，请重新登录' : ''
    });
  },
  onWechatLogin() {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    return auth.login().then(() => this.finish(), e => this.setData({ error: this.message(e, '微信登录失败，请重试') })).finally(() => this.setData({ busy: false }));
  },
  onShowPassword() { this.setData({ mode: 'password', error: '', loginNameError: '', passwordError: '' }); },
  onBackChoice() { this.setData({ mode: 'choice', error: '' }); },
  onLoginNameInput(event) { this.setData({ loginName: event.detail.value, loginNameError: '', error: '' }); },
  onPasswordInput(event) { this.setData({ password: event.detail.value, passwordError: '', error: '' }); },
  onPasswordSubmit() {
    if (this.data.busy) return;
    const loginName = String(this.data.loginName || '').trim(), password = String(this.data.password || '');
    const loginNameError = loginName ? (/^[A-Za-z0-9_.-]{3,64}$/.test(loginName) ? '' : '账号格式不正确') : '请输入账号';
    const passwordError = password ? ([...password].length >= 6 ? '' : '密码至少6位') : '请输入密码';
    this.setData({ loginNameError, passwordError, error: '' });
    if (loginNameError || passwordError) return;
    this.setData({ busy: true });
    return auth.passwordLogin(loginName, password).then(() => this.finish(), e => {
      this.setData({ error: this.message(e, '登录失败，请重试'), password: e.code === 'UNAUTHORIZED' || e.code === 'LOGIN_LIMITED' ? '' : this.data.password });
    }).finally(() => this.setData({ busy: false }));
  },
  message(e, fallback) {
    if (e && e.code === 'UNAUTHORIZED') return '账号或密码错误';
    if (e && e.code === 'LOGIN_LIMITED') return '账号或密码错误次数过多，请稍后重试';
    return (e && e.message) || fallback;
  },
  finish() {
    if (this.data.reason === 'expired') wx.showToast({ title: '登录成功', icon: 'success' });
    wx.reLaunch({ url: designAccess.targetUrl(this.data.redirect) });
  }
});
