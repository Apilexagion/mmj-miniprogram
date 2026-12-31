import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHash } from 'node:crypto';
import { createAuth } from '../src/auth.js';

const token = 'd'.repeat(64);
const tokenHash = createHash('sha256').update(token).digest();
const account = (canViewDesigns) => ({
  id: 1001, role: 'customer', status: 'active', display_name: '加权客户', account_code: '123456',
  can_view_designs: canViewDesigns, channel: 'mini', expires_at: new Date(Date.now() + 3600000)
});
function appFor(canViewDesigns) {
  const a = account(canViewDesigns);
  const database = {
    query: async (sql, params) => {
      if (sql.includes('FROM auth_sessions s JOIN accounts a')) {
        assert.deepEqual(params[0], tokenHash);
        return [{ ...a, csrf_token: Buffer.alloc(32) }];
      }
      if (sql.includes('FROM favorites WHERE account_id')) return [{ materials: '1', plans: '2', cases: '3' }];
      throw Error('未预期SQL：' + sql);
    }
  };
  const app = express();
  app.use((req, res, next) => { res.locals.requestId = 'req-test'; next(); });
  app.use(createAuth({ auth: {} }, database).router);
  return app;
}
async function me(app) {
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/me', { headers: { Authorization: 'Bearer ' + token } });
    return { status: r.status, body: await r.json() };
  } finally { await new Promise(resolve => server.close(resolve)); }
}
test('小程序 /me 如实返回 canViewDesigns 布尔值', async () => {
  const weighted = await me(appFor(1));
  assert.equal(weighted.status, 200);
  assert.equal(weighted.body.data.canViewDesigns, true);
  assert.equal(weighted.body.data.role, 'customer');
  assert.deepEqual(weighted.body.data.favorites, { materials: 1, plans: 2, cases: 3 });
  const plain = await me(appFor(0));
  assert.equal(plain.status, 200);
  assert.equal(plain.body.data.canViewDesigns, false);
});
