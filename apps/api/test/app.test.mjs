import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
process.env.DATA_DIR = 'memory';
process.env.JWT_SECRET = 'test-secret-that-is-long-enough-123456';
const { createApp } = await import('../dist/main.js');
let app, base, n = 0;
before(async () => { app = await createApp(); await app.listen(0, '127.0.0.1'); base = `http://127.0.0.1:${app.getHttpServer().address().port}/api/v1`; });
after(() => app.close());
const MONTH = '2026-12', ON = '2026-12-15';

async function call(who, method, path, body, { status = 'ok', key, headers = {} } = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'idempotency-key': key ?? `test-key-${++n}`, ...(who && { authorization: `Bearer ${who.accessToken}` }), ...headers }, body: body && JSON.stringify(body) });
  const text = await res.text(); const json = text ? JSON.parse(text) : null;
  if (status === 'ok') assert.ok(res.ok, `${method} ${path} → ${res.status} ${text}`); else assert.equal(res.status, status, `${method} ${path} → ${res.status} ${text}`);
  return json;
}
async function person(name) {
  const tokens = await call(null, 'POST', '/auth/register', { fullName: name, email: `${name}${++n}@example.com`, password: 'correct horse battery' });
  const me = await call(tokens, 'GET', '/me');
  return { ...tokens, email: me.email, personal: me.personalSpaceId };
}
async function family() {
  const admin = await person('Asha'); const fam = await call(admin, 'POST', '/families', { name: 'Test family' });
  const { code } = await call(admin, 'POST', `/families/${fam.id}/invitations`, { contact: 'someone' });
  const member = await person('Ravi'); await call(member, 'POST', '/families/join', { code });
  const members = await call(admin, 'GET', `/families/${fam.id}/members`);
  return { admin, member, fam, s: `/spaces/${fam.spaceId}`, memberId: members.find((m) => m.displayName === 'Ravi').id, code };
}
const account = (who, s, name, type, opening, extra) => call(who, 'POST', `${s}/accounts`, { name, type, opening, openedOn: '2026-12-01', ...extra }).then((r) => r.id);
const cat = async (who, s, name) => (await call(who, 'GET', `${s}/categories`)).find((c) => c.name === name).id;
const balance = async (who, s, id) => (await call(who, 'GET', `${s}/accounts`)).find((a) => a.id === id).balance;

test('sign-in: wrong password, rotation, and a stolen refresh token', async () => {
  const p = await person('Meera');
  await call(null, 'POST', '/auth/login', { email: p.email, password: 'wrong' }, { status: 401 });
  await call(null, 'POST', '/auth/register', { fullName: 'x', email: p.email, password: 'long enough password' }, { status: 409 });
  await call(null, 'GET', '/me', undefined, { status: 401 });
  const next = await call(null, 'POST', '/auth/refresh', { refreshToken: p.refreshToken });
  await call(null, 'POST', '/auth/refresh', { refreshToken: p.refreshToken }, { status: 401 });
  await call(null, 'POST', '/auth/refresh', { refreshToken: next.refreshToken }, { status: 401 });
});
test('browsers get the refresh token only as a protected cookie', async () => {
  const p = await person('Web');
  const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-client': 'web' }, body: JSON.stringify({ email: p.email, password: 'correct horse battery' }) });
  assert.equal((await res.json()).refreshToken, undefined); assert.match(res.headers.get('set-cookie'), /HttpOnly.*SameSite=Strict/i);
});
test('families: invitation works once, roles are enforced, one admin always remains', async () => {
  const { admin, member, fam, memberId, code, s } = await family();
  const outsider = await person('Eve');
  await call(outsider, 'POST', '/families/join', { code }, { status: 400 });
  await call(member, 'POST', `/families/${fam.id}/invitations`, { contact: 'abc' }, { status: 403 });
  await call(member, 'PATCH', `/families/${fam.id}/members/${memberId}`, { role: 'Family Admin' }, { status: 403 });
  await call(member, 'POST', `${s}/accounts`, { name: 'x', type: 'cash', openedOn: ON }, { status: 403 });
  const me = (await call(admin, 'GET', `/families/${fam.id}/members`)).find((m) => m.isYou);
  await call(admin, 'PATCH', `/families/${fam.id}/members/${me.id}`, { role: 'Viewer' }, { status: 400 });
});
test('another family sees nothing, on every read and write', async () => {
  const { admin, fam, s } = await family(); const cash = await account(admin, s, 'Cash', 'cash', '1000');
  const other = await family(); const eve = other.admin;
  for (const p of ['accounts', 'categories', 'transactions', 'savings', 'commitments', 'incoming']) assert.deepEqual([(await call(eve, 'GET', `${s}/${p}`))].flat().flatMap((x) => x.groups ?? x), [], p);
  assert.deepEqual((await call(eve, 'GET', `${s}/plan?month=${MONTH}`)).items, []);
  assert.deepEqual(await call(eve, 'GET', `/families/${fam.id}/members`), []);
  await call(eve, 'GET', `${s}/summary?month=${MONTH}`, undefined, { status: 404 });
  await call(eve, 'POST', `${s}/transactions`, { kind: 'expense', amount: '5', accountId: cash, categoryId: await cat(admin, s, 'Kitchen'), description: 'x', on: ON }, { status: 404 });
  await call(eve, 'POST', `${s}/categories`, { name: 'x', kind: 'expense' }, { status: 404 });
});
test('a card bill payment is not a second expense', async () => {
  const p = await person('Card'); const s = `/spaces/${p.personal}`;
  const bank = await account(p, s, 'Bank', 'savings', '10000'); const card = await account(p, s, 'Card', 'credit_card', undefined, { card: { limit: '50000', statementDay: 12 } });
  await call(p, 'POST', `${s}/transactions`, { kind: 'expense', amount: '1000.10', accountId: card, categoryId: await cat(p, s, 'Kitchen'), description: 'Rice', on: ON });
  assert.equal(await balance(p, s, card), '1000.10');
  await call(p, 'POST', `${s}/transactions`, { kind: 'transfer', amount: '1000.10', accountId: bank, toAccountId: card, description: 'Card bill', on: ON });
  const sum = await call(p, 'GET', `${s}/summary?month=${MONTH}`);
  assert.equal(sum.expense, '1000.10'); assert.equal(sum.cardsDue, '0.00'); assert.equal(await balance(p, s, bank), '8999.90');
});
test('sending twice saves once; reversing restores the balance and only works once', async () => {
  const p = await person('Twice'); const s = `/spaces/${p.personal}`; const cash = await account(p, s, 'Cash', 'cash', '500');
  const body = { kind: 'expense', amount: '100', accountId: cash, categoryId: await cat(p, s, 'Kitchen'), description: 'Milk', on: ON };
  const [a, b] = await Promise.all([1, 2].map(() => call(p, 'POST', `${s}/transactions`, body, { key: 'same-key-123' })));
  assert.equal(a.id, b.id); assert.equal(await balance(p, s, cash), '400.00');
  await call(p, 'POST', `${s}/transactions`, { ...body, amount: '7' }, { key: 'same-key-123', status: 400 });
  await call(p, 'POST', `${s}/transactions/${a.id}/reverse`, { reason: 'Mistake' }); assert.equal(await balance(p, s, cash), '500.00');
  await call(p, 'POST', `${s}/transactions/${a.id}/reverse`, { reason: 'Mistake' }, { status: 400 });
  assert.equal((await call(p, 'GET', `${s}/summary?month=${MONTH}`)).expense, '0.00');
  for (const amount of ['0', '-5', '1.234', 'abc']) await call(p, 'POST', `${s}/transactions`, { ...body, amount }, { status: 400 });
});
test('an allotment: the family sees ₹5,000 given and nothing about how it is spent', async () => {
  const { admin, member, memberId, s } = await family(); const bank = await account(admin, s, 'Bank', 'savings', '20000');
  await call(member, 'POST', `${s}/allotments`, { memberId, amount: '5000', accountId: bank, on: ON }, { status: 403 });
  await call(admin, 'POST', `${s}/allotments`, { memberId, amount: '5000', accountId: bank, on: ON });
  const mine = `/spaces/${member.personal}`; const wallet = await account(member, mine, 'My cash', 'cash');
  const [money] = await call(member, 'GET', `${mine}/incoming`); assert.equal(money.amount, '5000.00');
  await call(member, 'POST', `${mine}/incoming/${money.id}/accept`, { accountId: wallet });
  await call(member, 'POST', `${mine}/incoming/${money.id}/accept`, { accountId: wallet }, { status: 400 });
  await call(member, 'POST', `${mine}/transactions`, { kind: 'expense', amount: '1200', accountId: wallet, categoryId: await cat(member, mine, 'Shopping'), description: 'Private thing', on: ON });
  assert.equal(await balance(member, mine, wallet), '3800.00');
  const sum = await call(admin, 'GET', `${s}/summary?month=${MONTH}`); assert.equal(sum.expense, '0.00'); assert.equal(sum.available, '15000.00');
  for (const p of ['accounts', 'transactions', 'incoming', 'savings']) { const r = await call(admin, 'GET', `${mine}/${p}`); assert.deepEqual(r.groups ?? r, [], p); }
  await call(admin, 'GET', `${mine}/summary?month=${MONTH}`, undefined, { status: 404 });
  assert.ok(!JSON.stringify(await call(admin, 'GET', `${s}/transactions`)).includes('Private thing'));
});
test('monthly plan: bills, part payments, committees and undo', async () => {
  const { admin, s } = await family();
  const file = { format: 'familyflow-import-1', asOf: '2026-12-01',
    accounts: [{ key: 'b', name: 'Bank', type: 'savings', groupName: 'Main', opening: '100000' }, { key: 'c', name: 'Committee A', type: 'committee', opening: '19000' }],
    pots: [{ name: 'Emergency', groupName: 'Main', amount: '35000' }], expected: [],
    plan: [{ key: 'r', section: 'expense', name: 'Rent', kind: 'bill', amount: '18000' }, { key: 'm', section: 'expense', name: 'Milk', kind: 'running', amount: '3000' }, { key: 'k', section: 'expense', name: 'Committee A', kind: 'commitment', amount: '20000', paid: [{ month: '2026-11', amount: '20000' }] }, { key: 'x', section: 'expense', name: 'Extra saving', kind: 'saving', amount: '4000' }],
    commitments: [{ name: 'Committee A', kind: 'committee', startsOn: '2026-11-15', endsOn: '2027-01-15', monthly: '20000', instalments: 3, paidBefore: 0, payout: '60000', planKey: 'k', accountKey: 'c', payments: [{ on: '2026-11-15', amount: '19000' }] }] };
  await call(admin, 'POST', `${s}/import`, file); await call(admin, 'POST', `${s}/import`, file, { status: 400 });
  const accounts = await call(admin, 'GET', `${s}/accounts`); const bank = accounts.find((a) => a.name === 'Bank').id;
  const plan = async () => Object.fromEntries((await call(admin, 'GET', `${s}/plan?month=${MONTH}`)).items.map((i) => [i.name, i]));
  let p = await plan(); const pay = (item, amount, o) => call(admin, 'POST', `${s}/plan/${item.id}/pay`, { month: MONTH, amount, accountId: bank, on: ON }, o);
  await pay(p.Rent, '18000'); await pay(p.Rent, '18000', { status: 400 }); await pay(p.Milk, '1000'); await pay(p.Milk, '500'); await pay(p['Committee A'], '19850'); await pay(p['Extra saving'], '4000');
  p = await plan(); assert.equal(p.Rent.left, '0.00'); assert.equal(p.Milk.left, '1500.00'); assert.equal(p['Committee A'].saved, '150.00'); assert.equal(p['Extra saving'].done, true);
  const sum = await call(admin, 'GET', `${s}/summary?month=${MONTH}`); assert.equal(sum.expense, '19500.00'); assert.equal(sum.committees, '38850.00'); assert.equal(sum.available, '60650.00');
  const [com] = await call(admin, 'GET', `${s}/commitments`); assert.equal(com.paidCount, 2); assert.equal(com.saved, '1150.00');
  const rent = (await call(admin, 'GET', `${s}/transactions?q=Rent`))[0]; await call(admin, 'POST', `${s}/transactions/${rent.id}/reverse`, { reason: 'Wrong month' });
  p = await plan(); assert.equal(p.Rent.done, false); await pay(p.Rent, '18000');
});
test('savings: 35,000, take 5,000, put it back (specification example)', async () => {
  const p = await person('Saver'); const s = `/spaces/${p.personal}`; const { id } = await call(p, 'POST', `${s}/savings`, { name: 'Emergency', target: '100000' });
  const total = async () => (await call(p, 'GET', `${s}/savings`)).total; const move = (kind, amount, reason, o) => call(p, 'POST', `${s}/savings/${id}/move`, { kind, amount, reason }, o);
  await move('deposit', '35000'); await move('withdrawal', '5000', undefined, { status: 400 }); await move('withdrawal', '5000', 'Medical'); assert.equal(await total(), '30000.00');
  await move('return', '6000', undefined, { status: 400 }); await move('return', '5000'); assert.equal(await total(), '35000.00'); await move('withdrawal', '40000', 'Too much', { status: 400 });
});
