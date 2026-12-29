import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MONTH, ON, account, balance, call, cat, family, person, url } from './helpers.mjs';

test('sign-in: wrong password, rotation, and a stolen refresh token', async () => {
  const p = await person('Meera');
  await call(null, 'POST', '/auth/login', { email: p.email, password: 'wrong' }, { status: 401 });
  await call(null, 'POST', '/auth/register', { fullName: 'x', email: p.email, password: 'long enough password' }, { status: 409 });
  await call(null, 'GET', '/me', undefined, { status: 401 });
  const renewed = await call(null, 'POST', '/auth/refresh', { refreshToken: p.refreshToken });
  await call(null, 'POST', '/auth/refresh', { refreshToken: p.refreshToken }, { status: 401 });
  await call(null, 'POST', '/auth/refresh', { refreshToken: renewed.refreshToken }, { status: 401 });
});
test('browsers get the refresh token only as a protected cookie', async () => {
  const p = await person('Web');
  const res = await fetch(`${url()}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-client': 'web' }, body: JSON.stringify({ email: p.email, password: 'correct horse battery' }) });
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
  for (const p of ['accounts', 'categories', 'transactions', 'savings', 'commitments', 'incoming', 'check', `plan?month=${MONTH}`]) await call(eve, 'GET', `${s}/${p}`, undefined, { status: 404 });
  await call(eve, 'GET', `/families/${fam.id}/members`, undefined, { status: 404 });
  // her own space must not open the way to another family's account, category or history either
  const own = other.s; const mine = await account(eve, own, 'Mine', 'cash', '50');
  await call(eve, 'POST', `${own}/transactions`, { kind: 'transfer', amount: '5', accountId: cash, toAccountId: mine, description: 'x', on: ON }, { status: 404 });
  await call(eve, 'POST', `${own}/transactions`, { kind: 'expense', amount: '5', accountId: mine, categoryId: await cat(admin, s, 'Kitchen'), description: 'x', on: ON }, { status: 400 });
  assert.deepEqual(await call(eve, 'GET', `${own}/transactions?accountId=${cash}`), []);
  const [theirs] = await call(admin, 'GET', `${s}/transactions`);
  await call(eve, 'POST', `${own}/transactions/${theirs.id}/reverse`, { reason: 'Mischief' }, { status: 404 });
  await call(eve, 'GET', `${s}/summary?month=${MONTH}`, undefined, { status: 404 });
  await call(eve, 'POST', `${s}/transactions`, { kind: 'expense', amount: '5', accountId: cash, categoryId: await cat(admin, s, 'Kitchen'), description: 'x', on: ON }, { status: 404 });
  await call(eve, 'POST', `${s}/categories`, { name: 'x', kind: 'expense' }, { status: 404 });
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
  for (const p of ['accounts', 'transactions', 'incoming', 'savings', 'check']) await call(admin, 'GET', `${mine}/${p}`, undefined, { status: 404 });
  await call(admin, 'GET', `${mine}/summary?month=${MONTH}`, undefined, { status: 404 });
  assert.ok(!JSON.stringify(await call(admin, 'GET', `${s}/transactions`)).includes('Private thing'));
});
test('someone who leaves, or loses permission, is shut out at once', async () => {
  const { admin, member, memberId, fam, s } = await family();
  await call(member, 'GET', `${s}/accounts`);
  await call(admin, 'PUT', `/families/${fam.id}/members/${memberId}/permissions`, { overrides: [{ code: 'finance.view', allowed: false }] });
  await call(member, 'GET', `${s}/accounts`, undefined, { status: 404 }); assert.equal((await call(member, 'GET', '/me')).families[0].spaceId, null);
  await call(admin, 'PATCH', `/families/${fam.id}/members/${memberId}`, { status: 'left' });
  await call(member, 'GET', `/families/${fam.id}/members`, undefined, { status: 404 }); assert.deepEqual((await call(member, 'GET', '/me')).families, []);
  const { code } = await call(admin, 'POST', `/families/${fam.id}/invitations`, { contact: 'again' }); await call(member, 'POST', '/families/join', { code }); await call(member, 'GET', `${s}/accounts`);
});
test('two admins cannot remove each other at the same moment', async () => {
  const { admin, member, memberId, fam } = await family(); await call(admin, 'PATCH', `/families/${fam.id}/members/${memberId}`, { role: 'Family Admin' });
  const me = (await call(admin, 'GET', `/families/${fam.id}/members`)).find((m) => m.isYou).id;
  const drop = (who, target) => fetch(`${url()}/families/${fam.id}/members/${target}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${who.accessToken}` }, body: '{"role":"Viewer"}' });
  const results = await Promise.all([drop(admin, memberId), drop(member, me)]); assert.equal(results.filter((r) => r.ok).length, 1);
});
