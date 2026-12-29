import { BadRequestException, Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Db, type Book } from './db.js';
import { Doc, IdempotencyKey, UserId, Zod, day, id, money, month, name } from './http.js';
import { D, balances, createAccounts, dec, isDebt, openAccount, post, text, today, total, type Entry } from './ledger.js';
import { systemLedger } from './spaces.js';

const TYPES = ['cash', 'savings', 'current', 'credit_card', 'wallet', 'investment', 'owed_to_us', 'committee', 'other'] as const;
const NewAccount = z.object({
  name, type: z.enum(TYPES), institution: z.string().trim().max(80).optional(), groupName: z.string().trim().max(80).optional(),
  last4: z.string().regex(/^\d{4}$/, 'Enter only the last 4 digits').optional(), opening: money.optional(), openedOn: day,
  card: z.object({ limit: money, statementDay: z.number().int().min(1).max(31) }).optional(),
}).refine((v) => (v.type === 'credit_card') === !!v.card, { message: 'A credit card needs its limit and statement day', path: ['card'] });
const NewCategory = z.object({ name, kind: z.enum(['income', 'expense']) });
const NewTransaction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('expense'), amount: money, accountId: id, categoryId: id, description: name, on: day, notes: z.string().max(500).optional() }),
  z.object({ kind: z.literal('income'), amount: money, accountId: id, categoryId: id, description: name, on: day, notes: z.string().max(500).optional() }),
  z.object({ kind: z.literal('transfer'), amount: money, accountId: id, toAccountId: id, description: name, on: day, notes: z.string().max(500).optional() }),
]);
const List = z.object({ month: month.optional(), accountId: id.optional(), q: z.string().trim().max(80).optional(), before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const Reverse = z.object({ reason: z.string().trim().min(3, 'Say why').max(200) });
const Month = z.object({ month });
const Allot = z.object({ memberId: id, amount: money, accountId: id, note: z.string().trim().max(200).optional(), on: day });
const AcceptMoney = z.object({ accountId: id });

/** The month `by` months away from `month`. */
const shift = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + by, 1)).toISOString().slice(0, 7);

async function record(book: Book, input: z.infer<typeof NewTransaction>) {
  const amount = D(input.amount);
  const account = await openAccount(book, input.accountId);
  const entries: Entry[] = [];
  let type: string = input.kind;
  if (input.kind === 'transfer') {
    const to = await openAccount(book, input.toAccountId);
    if (to._id === account._id) throw new BadRequestException('Choose two different accounts');
    if (isDebt(to.type)) type = 'card_payment'; // pays off a debt, so it is never a second expense
    else if (to.type === 'committee' || account.type === 'committee') type = 'committee';
    entries.push({ ledgerId: to._id, amount }, { ledgerId: account._id, amount: amount.neg() });
  } else {
    const category = await book.categories.one({ _id: input.categoryId, kind: input.kind });
    if (!category) throw new BadRequestException('Choose a category');
    const sign = input.kind === 'expense' ? 1 : -1;
    entries.push({ ledgerId: systemLedger(book.space._id, input.kind), amount: amount.times(sign), categoryId: category._id }, { ledgerId: account._id, amount: amount.times(-sign) });
  }
  return post(book, { type, description: input.description, notes: input.notes, on: input.on, entries });
}

@ApiTags('Money') @Controller('spaces/:spaceId')
export class MoneyController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get('accounts') @Doc('Accounts with balances')
  accounts(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.read(userId, spaceId, async (book) => {
      const [rows, bal] = await Promise.all([book.accounts.all({}, { sort: { sort: 1 } }), balances(book)]);
      return rows.map((a) => {
        const raw = bal.get(a._id) ?? D(0);
        const debt = isDebt(a.type);
        const shown = debt ? raw.neg() : raw;
        return {
          id: a._id, name: a.name, type: a.type, institution: a.institution, groupName: a.groupName, last4: a.last4, status: a.status, needsReview: a.needsReview, isDebt: debt, balance: text(shown),
          card: a.card && { limit: text(a.card.limit), available: text(D(a.card.limit).minus(shown)), statementDay: a.card.statementDay },
        };
      });
    });
  }
  @Post('accounts') @Doc('Add an account', NewAccount, { money: true })
  addAccount(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(NewAccount)) body: z.infer<typeof NewAccount>) {
    return this.db.write(userId, spaceId, 'accounts.manage', async (book) => ({ id: (await createAccounts(book, [body]))[0]! }), { key, input: ['account', body] });
  }
  @Get('categories') @Doc('Categories')
  categories(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.read(userId, spaceId, async (book) => (await book.categories.all({ archivedAt: null }, { sort: { name: 1 } })).map((c) => ({ id: c._id, name: c.name, kind: c.kind })));
  }
  @Post('categories') @Doc('Add a category', NewCategory)
  addCategory(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Body(new Zod(NewCategory)) body: z.infer<typeof NewCategory>) {
    return this.db.write(userId, spaceId, 'budgets.manage', async (book) => ({ id: (await book.categories.add({ ...body, archivedAt: null }))._id, ...body }));
  }

  @Get('transactions') @Doc('Transactions, newest first')
  list(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Query(new Zod(List)) q: z.infer<typeof List>) {
    return this.db.read(userId, spaceId, async (book) => {
      const [rows, accounts, categories] = await Promise.all([
        book.transactions.all({
          ...(q.month && { on: { $gte: `${q.month}-01`, $lte: `${q.month}-31` } }), ...(q.before && { number: { $lt: q.before } }), ...(q.accountId && { 'entries.ledgerId': q.accountId }),
          ...(q.q && { description: { $regex: q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }),
        }, { sort: { number: -1 }, limit: q.limit }),
        book.accounts.all(), book.categories.all(),
      ]);
      const accountName = new Map(accounts.map((a) => [a._id, a.name]));
      const categoryName = new Map(categories.map((c) => [c._id, c.name]));
      return rows.map((t) => {
        const own = t.entries.filter((e) => accountName.has(e.ledgerId));
        const nameWhere = (pick: (amount: ReturnType<typeof D>) => boolean) => accountName.get(own.find((e) => pick(D(e.amount)))?.ledgerId ?? '') ?? null;
        return {
          id: t._id, number: t.number, type: t.type, description: t.description, notes: t.notes, on: t.on, amount: text(t.amount), needsReview: t.needsReview,
          category: categoryName.get(t.entries.find((e) => e.categoryId)?.categoryId ?? '') ?? null, from: nameWhere((a) => a.lt(0)), to: nameWhere((a) => a.gt(0)),
          reversed: t.reversedById !== null, isReversal: t.reversesId !== null,
        };
      });
    });
  }
  @Post('transactions') @Doc('Record an expense, income or transfer', NewTransaction, { money: true })
  add(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(NewTransaction)) body: z.infer<typeof NewTransaction>) {
    return this.db.write(userId, spaceId, 'transactions.create', async (book) => ({ id: await record(book, body) }), { key, input: ['transaction', body] });
  }
  @Post('transactions/:id/reverse') @Doc('Undo a transaction with an opposite one', Reverse, { money: true })
  reverse(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) txId: string, @IdempotencyKey() key: string, @Body(new Zod(Reverse)) body: z.infer<typeof Reverse>) {
    return this.db.write(userId, spaceId, 'transactions.reverse', async (book) => {
      const old = await book.transactions.get(txId, 'Transaction not found');
      if (old.reversedById) throw new BadRequestException('This was already reversed');
      if (old.reversesId) throw new BadRequestException('A reversal cannot itself be reversed. Record it again instead.');
      if (old.crossesSpaces) throw new BadRequestException('Money sent between family and personal cannot be reversed from one side. Send it back instead.');
      const newId = await post(book, {
        type: 'reversal', description: `Reversed: ${old.description}`, notes: body.reason, on: today(book), reversesId: old._id,
        entries: old.entries.map((e) => ({ ledgerId: e.ledgerId, amount: D(e.amount).neg(), categoryId: e.categoryId })),
      });
      if (!(await book.markReversed(old._id, newId))) throw new BadRequestException('This was already reversed');
      await book.planPayments.set({ transactionId: old._id }, { reversed: true });
      await book.commitmentPayments.set({ transactionId: old._id }, { reversed: true });
      return { id: newId };
    }, { key, input: ['reverse', txId, body] });
  }

  @Get('summary') @Doc('Totals for a month')
  summary(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Query(new Zod(Month)) q: z.infer<typeof Month>) {
    return this.db.read(userId, spaceId, async (book) => {
      const months = [-5, -4, -3, -2, -1, 0].map((by) => shift(q.month, by));
      const [income, expense] = [systemLedger(spaceId, 'income'), systemLedger(spaceId, 'expense')];
      const [flow, cats, categories, accounts, bal] = await Promise.all([
        book.transactions.sum<{ _id: { month: string; ledger: string }; total: string }>({ on: { $gte: `${months[0]}-01`, $lte: `${q.month}-31` } }, [
          { $unwind: '$entries' }, { $match: { 'entries.ledgerId': { $in: [income, expense] } } },
          { $group: { _id: { month: { $substrBytes: ['$on', 0, 7] }, ledger: '$entries.ledgerId' }, total: { $sum: '$entries.amount' } } }, { $set: { total: { $toString: '$total' } } },
        ]),
        book.transactions.sum<{ _id: string; total: string }>({ on: { $gte: `${q.month}-01`, $lte: `${q.month}-31` } }, [
          { $unwind: '$entries' }, { $match: { 'entries.ledgerId': expense } }, { $group: { _id: '$entries.categoryId', total: { $sum: '$entries.amount' } } },
          { $match: { total: { $ne: 0 } } }, { $sort: { total: -1 } }, { $set: { total: { $toString: '$total' } } },
        ]),
        book.categories.all(), book.accounts.all(), balances(book),
      ]);
      const sum = (pick: (type: string) => boolean) => accounts.filter((a) => pick(a.type)).reduce((s, a) => s.plus(bal.get(a._id) ?? 0), D(0));
      const at = (m: string, ledger: string) => text(D(flow.find((f) => f._id.month === m && f._id.ledger === ledger)?.total).times(ledger === income ? -1 : 1));
      return {
        income: at(q.month, income), expense: at(q.month, expense),
        available: text(sum((t) => ['cash', 'savings', 'current', 'wallet', 'other'].includes(t))), owedToUs: text(sum((t) => t === 'owed_to_us')), committees: text(sum((t) => t === 'committee')),
        investments: text(sum((t) => t === 'investment')), cardsDue: text(sum(isDebt).neg()), netWorth: text(sum((t) => t !== 'savings_used')),
        months: months.map((m) => ({ month: m, income: at(m, income), expense: at(m, expense) })), categories: cats.map((c) => ({ name: categories.find((x) => x._id === c._id)?.name ?? 'Other', amount: text(c.total) })),
      };
    });
  }

  @Get('check') @Doc('Adds up every entry again and compares it with the stored balances')
  check(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.read(userId, spaceId, async (book) => {
      const [bal, sums] = await Promise.all([balances(book), book.transactions.sum<{ _id: string; total: string }>({}, [{ $unwind: '$entries' }, { $group: { _id: '$entries.ledgerId', total: { $sum: '$entries.amount' } } }, { $set: { total: { $toString: '$total' } } }])]);
      const added = new Map(sums.map((s) => [s._id, D(s.total)]));
      const wrong = [...bal].filter(([ledger, b]) => !b.eq(added.get(ledger) ?? 0)).map(([ledger]) => ledger);
      return { ok: wrong.length === 0 && total([...bal.values()]).isZero() && sums.every((s) => bal.has(s._id)), ledgers: bal.size, wrong };
    });
  }

  @Post('allotments') @Doc("Give a member family money for their personal use. The family sees the amount given, never how it is spent.", Allot, { money: true })
  allot(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(Allot)) body: z.infer<typeof Allot>) {
    return this.db.write(userId, spaceId, 'withdrawals.approve', async (book) => {
      const from = await openAccount(book, body.accountId);
      const to = await book.personalSpaceOf(body.memberId);
      if (!to.spaceId) throw new BadRequestException('This person needs to join with their own login first');
      const amount = D(body.amount);
      const txId = await post(book, { type: 'transfer', description: `Allotted to ${to.name}`, notes: body.note, on: body.on, crossesSpaces: true, entries: [{ ledgerId: systemLedger(spaceId, 'between_spaces'), amount }, { ledgerId: from._id, amount: amount.neg() }] });
      await book.send({ kind: 'allotment', toSpaceId: to.spaceId, amount: dec(amount), fromTransactionId: txId });
      return { id: txId };
    }, { key, input: ['allot', body] });
  }
  @Get('incoming') @Doc('Money sent to you that you have not placed in an account yet')
  incoming(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.read(userId, spaceId, async (book) => (await book.waiting()).map((t) => ({ id: t._id, kind: t.kind, amount: text(t.amount), on: t.createdAt })));
  }
  @Post('incoming/:id/accept') @Doc('Place received money in one of your accounts', AcceptMoney, { money: true })
  accept(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) transferId: string, @IdempotencyKey() key: string, @Body(new Zod(AcceptMoney)) body: z.infer<typeof AcceptMoney>) {
    return this.db.write(userId, spaceId, 'transactions.create', async (book) => {
      const account = await openAccount(book, body.accountId);
      const transfer = (await book.waiting()).find((t) => t._id === transferId);
      if (!transfer) throw new BadRequestException('This was already accepted');
      const amount = D(transfer.amount);
      const txId = await post(book, { type: 'transfer', description: 'Received from family', on: today(book), crossesSpaces: true, entries: [{ ledgerId: account._id, amount }, { ledgerId: systemLedger(spaceId, 'between_spaces'), amount: amount.neg() }] });
      if (!(await book.claim(transferId, txId))) throw new BadRequestException('This was already accepted');
      await book.audit('accepted', 'transfer', transferId, { amount: amount.toString() });
      return { id: txId };
    }, { key, input: ['accept', transferId, body] });
  }
}
