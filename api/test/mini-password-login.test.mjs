import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import express from 'express';
import { createAuth } from '../src/auth.js';
import { hashPassword } from '../src/passwords.js';

// 真实 scrypt 密码摘要与 createAuth 路由；数据库/审计为窄替身，不连接生产。
const digest = token => createHash('sha256').update(token).digest();
const password = 'StaffPass2026!';

async function fixture(t, overrides = {}) {
  const hash = await hashPassword(password);
  const accounts = [
    { id: 51, role: 'employee', status: 'active', login_name: 'staff01', display_name: '张员工', account_code: '000003', must_change_password: 1, password_hash: hash, failed_login_count: 0, locked_until: null, can_view_designs: 0 },
    { id: 52, role: 'designer', status: 'active', login_name: 'designer01', display_name: '李设计师', account_code: '000005', must_change_password: 0, password_hash: hash, failed_login_count: 0, locked_until: null, can_view_designs: 0 },
    { id: 53, role: 'customer', status: 'active', login_name: 'plain_customer', display_name: '普通客户', account_code: '100001', must_change_password: 0, password_hash: hash, failed_login_count: 0, locked_until: null, can_view_designs: 0 },
    { id: 54, role: 'employee', status: 'disabled', login_name: 'disabled_staff', display_name: '停用员工', account_code: '000004', must_change_password: 1, password_hash: hash, failed_login_count: 0, locked_until: null, can_view_designs: 0 }
  ];
  const sessions = new Map(), audits = [];
  const database = {
    transaction: async work => work(database),
    query: async (sql, params = []) => {
      if (sql.startsWith('SELECT * FROM accounts WHERE login_name=?')) return accounts.filter(a => a.login_name === params[0]);
      if (sql.startsWith('INSERT INTO audit_logs')) { audits.push({ action: params[1], result: params[4], reason: JSON.parse(params[7] || '{}').reason }); return {}; }
      if (sql.startsWith('UPDATE accounts SET failed_login_count')) {
        const a = accounts.find(row => row.id === params[2]);
        if (a) { a.failed_login_count = params[0]; a.locked_until = params[1]; }
        return {};
      }
      if (sql.startsWith('INSERT INTO auth_sessions')) {
        const key = Buffer.from(params[0]).toString('hex');
        sessions.set(key, { account_id: params[1], channel: params[2], csrf_token: params[3], expires_at: params[4] });
        return {};
      }
      if (sql.includes('FROM auth_sessions s JOIN accounts a')) {
        const s = sessions.get(Buffer.isBuffer(params[0]) ? params[0].toString('hex') : String(params[0]));
        if (!s) return [];
        const a = accounts.find(row => row.id === s.account_id);
        return a ? [{ ...a, channel: s.channel, csrf_token: s.csrf_token, expires_at: s.expires_at }] : [];
      }
      if (sql.includes('FROM favorites WHERE account_id')) return [{ materials: '1', plans: '2', cases: '3' }];
      if (sql.startsWith('DELETE FROM auth_sessions')) return {};
      if (sql.startsWith('SELECT id FROM accounts WHERE id=? FOR UPDATE')) return accounts.filter(a => String(a.id) === String(params[0]));
      throw Error('未预期SQL：' + sql);
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { res.locals.requestId = 'req-mini-pw'; next(); });
  app.use(createAuth({ auth: { PUBLIC_BASE_URL: 'https://xcx.mmjai.cn', ...overrides } }, database).router);
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: { code: err.code ?? 'FIXTURE_ERROR', message: err.message }, requestId: 'req-mini-pw' }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) });
  const get = (path, headers = {}) => fetch(base + path, { headers });
  return { accounts, sessions, audits, post, get };
}

test('后台员工账密登录签发mini令牌，授予与加权微信登录一致的小程序访问权', async t => {
  const f = await fixture(t);
  for (const name of ['staff01', 'designer01']) {
    f.sessions.clear();
    const r = await f.post('/auth/password', { loginName: name, password });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('set-cookie'), null, '不得签发后台Cookie');
    const body = await r.json();
    assert.match(body.data.token, /^[a-f0-9]{64}$/);
    assert.equal(body.data.user.role, 'customer');
    assert.equal(body.data.user.status, 'active');
    assert.equal(body.data.user.canViewDesigns, true);
    assert.equal(body.data.user.loginName, undefined, '不得暴露后台登录名');
    assert.equal(f.sessions.get(digest(body.data.token).toString('hex')).channel, 'mini');
    const me = await f.get('/me', { Authorization: 'Bearer ' + body.data.token });
    assert.equal(me.status, 200);
    const meBody = await me.json();
    assert.equal(meBody.data.canViewDesigns, true);
    assert.deepEqual(meBody.data.favorites, { materials: 1, plans: 2, cases: 3 });
    const admin = await f.get('/admin/auth/session', { Cookie: '__Host-mmj_session=' + body.data.token });
    assert.equal(admin.status, 400, 'mini令牌不能作为后台Cookie使用');
  }
  assert.equal(f.audits.filter(a => a.action === 'auth.mini.password.login' && a.result === 'success').length, 2);
});

test('账密登录拒绝错误密码、停用账号、客户账号与非法输入并给出明确错误码', async t => {
  const f = await fixture(t);
  const wrong = await f.post('/auth/password', { loginName: 'staff01', password: 'WrongPassword!' });
  assert.equal(wrong.status, 401);
  const wrongBody = await wrong.json();
  assert.equal(wrongBody.error.code, 'UNAUTHORIZED');
  assert.equal(wrongBody.error.message, '账号或密码错误');
  const disabled = await f.post('/auth/password', { loginName: 'disabled_staff', password });
  assert.equal(disabled.status, 401);
  const customer = await f.post('/auth/password', { loginName: 'plain_customer', password });
  assert.equal(customer.status, 401, '普通微信客户不得经后台账密入口登录');
  for (const body of [{ loginName: '', password }, { loginName: 'staff01', password: '' }, { loginName: 'ab', password }, { loginName: 'staff01', password: '123' }, { loginName: 'staff01', password, extra: 1 }]) {
    const r = await f.post('/auth/password', body);
    assert.equal(r.status, 400);
  }
  assert.ok(f.audits.some(a => a.action === 'auth.mini.password.login' && a.result === 'failure' && a.reason === 'INVALID_CREDENTIALS'));
});

test('连续错误达到阈值锁定账号，明确返回登录受限', async t => {
  const f = await fixture(t, { LOGIN_FAIL_LIMIT: '2' });
  const first = await f.post('/auth/password', { loginName: 'staff01', password: 'WrongPassword!' });
  assert.equal(first.status, 401);
  const second = await f.post('/auth/password', { loginName: 'staff01', password: 'WrongPassword!' });
  assert.equal(second.status, 429, '达到失败阈值即锁定并提示登录受限');
  const blocked = await f.post('/auth/password', { loginName: 'staff01', password });
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error.code, 'LOGIN_LIMITED');
});

test('微信登录与账密登录的 /me 契约一致，会话失效返回401', async t => {
  const f = await fixture(t);
  const okLogin = await f.post('/auth/password', { loginName: 'staff01', password });
  const token = (await okLogin.json()).data.token;
  const valid = await f.get('/me', { Authorization: 'Bearer ' + token });
  assert.equal(valid.status, 200);
  f.sessions.clear();
  const invalid = await f.get('/me', { Authorization: 'Bearer ' + token });
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).error.message, '登录已失效');
});
