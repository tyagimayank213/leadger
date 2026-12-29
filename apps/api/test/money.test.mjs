import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Decimal128, MONTH, ON, account, balance, call, cat, family, next, person, store, url } from './helpers.mjs';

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

test('many requests at once: nothing is lost, paid twice or overdrawn', async () => {
  const p = await person('Busy'); const s = `/spaces/${p.personal}`; const cash = await account(p, s, 'Cash', 'cash', '1000'); const kitchen = await cat(p, s, 'Kitchen');
  await Promise.all(Array.from({ length: 15 }, () => call(p, 'POST', `${s}/transactions`, { kind: 'expense', amount: '0.10', accountId: cash, categoryId: kitchen, description: 'Tea', on: ON })));
  assert.equal(await balance(p, s, cash), '998.50');
  const tries = async (path, body) => (await Promise.all(Array.from({ length: 5 }, () => fetch(url() + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${p.accessToken}`, 'idempotency-key': `race-key-${next()}` }, body: JSON.stringify(body) })))).filter((r) => r.ok).length;
  const { id: line } = await call(p, 'POST', `${s}/plan`, { section: 'expense', name: 'Rent', kind: 'bill', amount: '100' });
  assert.equal(await tries(`${s}/plan/${line}/pay`, { month: MONTH, amount: '100', accountId: cash, on: ON }), 1);
  const { id: pot } = await call(p, 'POST', `${s}/savings`, { name: 'Pot' }); await call(p, 'POST', `${s}/savings/${pot}/move`, { kind: 'deposit', amount: '100' });
  assert.equal(await tries(`${s}/savings/${pot}/move`, { kind: 'withdrawal', amount: '60', reason: 'Race' }), 1);
  const list = await call(p, 'GET', `${s}/transactions`); assert.equal(await tries(`${s}/transactions/${list.at(-2).id}/reverse`, { reason: 'Race' }), 1);
  assert.deepEqual(list.map((t) => t.number), Array.from({ length: 17 }, (_, i) => 17 - i));
  const check = await call(p, 'GET', `${s}/check`); assert.equal(check.ok, true); assert.deepEqual(check.wrong, []);
});
test('the database itself refuses unbalanced money, inexact amounts and unexplained withdrawals', async () => {
  const d = (v) => Decimal128.fromString(v); const row = (over) => ({ _id: `t${next()}`, spaceId: `s${next()}`, number: 1, on: ON, createdBy: 'u', amount: d('5'), entries: [{ ledgerId: 'a', amount: d('5') }, { ledgerId: 'b', amount: d('-5') }], ...over });
  const refused = (name, doc) => assert.rejects(store.collection(name).insertOne(doc), { code: 121 });
  await store.collection('transactions').insertOne(row({}));
  await refused('transactions', row({ entries: [{ ledgerId: 'a', amount: d('5') }, { ledgerId: 'b', amount: d('-4.99') }] }));
  await refused('transactions', row({ entries: [{ ledgerId: 'a', amount: 5 }, { ledgerId: 'b', amount: -5 }] })); await refused('transactions', row({ amount: d('0') })); await refused('transactions', row({ entries: [] }));
  await refused('ledgers', { _id: 'l', spaceId: 's', class: 'asset', balance: 1.1 });
  await refused('savings_movements', { _id: 'm', spaceId: 's', potId: 'p', kind: 'withdrawal', amount: d('-5'), reason: null }); await refused('spaces', { _id: 'x', kind: 'family', familyId: 'f', ownerUserId: 'u' });
  await assert.rejects(store.collection('transactions').updateMany({}, { $set: { 'entries.0.amount': d('9') } }), { code: 121 });
});
