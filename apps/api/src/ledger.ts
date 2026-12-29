import { BadRequestException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { randomUUID } from 'node:crypto';
import { D, dec, type Book, type Num } from './db.js';
import { systemLedger } from './spaces.js';

export { D, dec } from './db.js';
export type Entry = { ledgerId: string; amount: Decimal; categoryId?: string | null };
export type Posting = { type: string; description: string; on: string; entries: Entry[]; notes?: string; reversesId?: string; needsReview?: boolean; crossesSpaces?: boolean };
export const text = (v: Num) => D(v).toDecimalPlaces(2).toFixed(2);
export const total = (list: Num[]) => list.reduce<Decimal>((s, v) => s.plus(D(v)), D(0));
/** Today's date where the space's people live. */
export const today = (book: Book) => new Intl.DateTimeFormat('en-CA', { timeZone: book.space.timezone }).format(new Date());
export const isDebt = (type: string) => type === 'credit_card';

/** The only door through which money moves. Checked here, and again by the database when it saves. */
export async function postAll(book: Book, postings: Posting[]): Promise<string[]> {
  if (!postings.length) return [];
  const changes = new Map<string, Decimal>();
  for (const p of postings) {
    if (p.entries.length < 2 || !total(p.entries.map((e) => e.amount)).isZero()) throw new Error(`Entries do not balance: ${p.type}`);
    for (const e of p.entries) changes.set(e.ledgerId, (changes.get(e.ledgerId) ?? D(0)).plus(e.amount));
  }
  const first = await book.nextNumbers(postings.length);
  const rows = await book.transactions.addAll(postings.map((p, i) => ({
    number: first + i, type: p.type, description: p.description, notes: p.notes ?? null, on: p.on, currency: book.space.currency, needsReview: p.needsReview ?? false,
    amount: dec(total(p.entries.filter((e) => e.amount.gt(0)).map((e) => e.amount))),
    entries: p.entries.map((e) => ({ ledgerId: e.ledgerId, amount: dec(e.amount), categoryId: e.categoryId ?? null })),
    reversesId: p.reversesId ?? null, reversedById: null, crossesSpaces: p.crossesSpaces ?? false, createdBy: book.userId, createdAt: new Date(),
  })));
  await book.settle(changes);
  await book.auditLogs.addAll(rows.map((r) => ({ actorUserId: book.userId, action: r.reversesId ? 'reversed' : 'posted', entity: 'transaction', entityId: r.reversesId ?? r._id, after: { type: r.type, amount: r.amount.toString() }, at: new Date() })));
  return rows.map((r) => r._id);
}
export const post = async (book: Book, posting: Posting) => (await postAll(book, [posting]))[0]!;

export async function openAccount(book: Book, id: string) {
  const account = await book.accounts.get(id, 'Account not found');
  if (account.status !== 'active') throw new BadRequestException('This account is closed');
  return account;
}

export type NewAccount = { name: string; type: string; institution?: string; groupName?: string; last4?: string; opening?: string; openedOn: string; card?: { limit: string; statementDay: number }; needsReview?: boolean };
/** Creates accounts with their opening balances, all in a few round trips however many there are. */
export async function createAccounts(book: Book, list: NewAccount[]) {
  const ids = list.map(() => randomUUID());
  const start = await book.accounts.count();
  await book.ledgers.addAll(list.map((a, i) => ({ _id: ids[i]!, class: isDebt(a.type) ? 'liability' as const : 'asset' as const, balance: dec(0) })));
  await book.accounts.addAll(list.map((a, i) => ({
    _id: ids[i]!, name: a.name, type: a.type, institution: a.institution ?? null, groupName: a.groupName ?? null, last4: a.last4 ?? null, status: 'active' as const, needsReview: a.needsReview ?? false,
    card: a.card ? { limit: dec(a.card.limit), statementDay: a.card.statementDay } : null, openedOn: a.openedOn, createdAt: new Date(), sort: start + i,
  })));
  await postAll(book, list.flatMap((a, i) => {
    const amount = isDebt(a.type) ? D(a.opening).neg() : D(a.opening); // a card's opening balance is what is owed
    return amount.isZero() ? [] : [opening(book, ids[i]!, amount, `Opening balance: ${a.name}`, a.openedOn, a.needsReview)];
  }));
  return ids;
}
export const opening = (book: Book, accountId: string, amount: Decimal, description: string, on: string, needsReview?: boolean): Posting => ({
  type: 'opening', description, on, needsReview, entries: [{ ledgerId: accountId, amount }, { ledgerId: systemLedger(book.space._id, 'opening'), amount: amount.neg() }],
});

export async function balances(book: Book) { return new Map((await book.ledgers.all()).map((l) => [l._id, D(l.balance)])); }
