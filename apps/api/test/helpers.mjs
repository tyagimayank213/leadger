// Starts one server on a throwaway database, and the small steps the tests share.
import assert from 'node:assert/strict';
import { after, before } from 'node:test';
// Uses TEST_MONGODB_URI when given (never a real family's database), otherwise a throwaway MongoDB.
const mongo = process.env.TEST_MONGODB_URI ? null : await (await import('mongodb-memory-server')).MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
process.env.MONGODB_URI = process.env.TEST_MONGODB_URI ?? mongo.getUri();
process.env.MONGODB_DATABASE = `ff_test_${Date.now()}_${process.pid}`;
process.env.JWT_SECRET = 'test-secret-that-is-long-enough-123456';
export const { MongoClient, Decimal128 } = await import('mongodb');
const { createApp } = await import('../dist/main.js');
export const raw = new MongoClient(process.env.MONGODB_URI); export const store = raw.db(process.env.MONGODB_DATABASE);
let app, base, n = 0;
export const next = () => ++n;
export const url = () => base;
before(async () => { app = await createApp(); await app.listen(0, '127.0.0.1'); base = `http://127.0.0.1:${app.getHttpServer().address().port}/api/v1`; });
after(async () => { await app.close(); await store.dropDatabase(); await raw.close(); await mongo?.stop(); });
export const MONTH = '2026-12', ON = '2026-12-15';

export async function call(who, method, path, body, { status = 'ok', key, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'idempotency-key': key ?? `test-key-${++n}`, ...(who && { authorization: `Bearer ${who.accessToken}` }), ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text(); const json = text ? JSON.parse(text) : null;
  if (status === 'ok') assert.ok(res.ok, `${method} ${path} → ${res.status} ${text}`); else assert.equal(res.status, status, `${method} ${path} → ${res.status} ${text}`);
  return json;
}
export async function person(name) {
  const tokens = await call(null, 'POST', '/auth/register', { fullName: name, email: `${name}${++n}@example.com`, password: 'correct horse battery' });
  const me = await call(tokens, 'GET', '/me');
  return { ...tokens, email: me.email, personal: me.personalSpaceId };
}
export async function family() {
  const admin = await person('Asha'); const fam = await call(admin, 'POST', '/families', { name: 'Test family' });
  const { code } = await call(admin, 'POST', `/families/${fam.id}/invitations`, { contact: 'someone' });
  const member = await person('Ravi'); await call(member, 'POST', '/families/join', { code });
  const members = await call(admin, 'GET', `/families/${fam.id}/members`);
  return { admin, member, fam, s: `/spaces/${fam.spaceId}`, memberId: members.find((m) => m.displayName === 'Ravi').id, code };
}
export const account = (who, s, name, type, opening, extra) => call(who, 'POST', `${s}/accounts`, { name, type, opening, openedOn: '2026-12-01', ...extra }).then((r) => r.id);
export const cat = async (who, s, name) => (await call(who, 'GET', `${s}/categories`)).find((c) => c.name === name).id;
export const balance = async (who, s, id) => (await call(who, 'GET', `${s}/accounts`)).find((a) => a.id === id).balance;

