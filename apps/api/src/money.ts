import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Db, type Tx } from './db.js';
import { Doc, IdempotencyKey, UserId, Zod, day, id, money, month, name, once } from './http.js';
import { D, audit, balances, createAccount, isDebt, monthStart, openAccount, post, systemLedger, text, type Entry } from './ledger.js';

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

export async function requirePermission(tx: Tx, spaceId: string, code: string) {
  const [row] = await tx.$queryRaw<{ ok: boolean }[]>`select (owner_user_id = current_user_id() or (kind = 'family' and member_can(family_id, ${code}))) as ok from spaces where id = ${spaceId}::uuid`;
  if (!row) throw new NotFoundException('Space not found');
  if (!row.ok) throw new ForbiddenException('You do not have permission to do this');
}

export async function record(tx: Tx, userId: string, spaceId: string, input: z.infer<typeof NewTransaction>) {
  const amount = D(input.amount);
  const account = await openAccount(tx, spaceId, input.accountId);
  const entries: Entry[] = [];
  let type: string = input.kind;
  if (input.kind === 'transfer') {
    const to = await openAccount(tx, spaceId, input.toAccountId);
    if (to.id === account.id) throw new BadRequestException('Choose two different accounts');
    if (isDebt(to.type)) type = 'card_payment'; // pays off a debt, so it is never a second expense
    else if (to.type === 'committee' || account.type === 'committee') type = 'committee';
    entries.push({ ledgerId: to.ledger_account_id, amount }, { ledgerId: account.ledger_account_id, amount: amount.neg() });
  } else {
    const category = await tx.transaction_categories.findFirst({ where: { id: input.categoryId, space_id: spaceId, kind: input.kind } });
    if (!category) throw new BadRequestException('Choose a category');
    const other = await systemLedger(tx, spaceId, input.kind);
    const sign = input.kind === 'expense' ? 1 : -1;
    entries.push({ ledgerId: other, amount: amount.times(sign), categoryId: category.id }, { ledgerId: account.ledger_account_id, amount: amount.times(-sign) });
  }
  return post(tx, { spaceId, userId, type, description: input.description, notes: input.notes, on: new Date(`${input.on}T00:00:00Z`), entries });
}

@ApiTags('Money') @Controller('spaces/:spaceId')
export class MoneyController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get('accounts') @Doc('Accounts with balances')
  accounts(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.asUser(userId, async (tx) => {
      const [rows, bal] = [await tx.accounts.findMany({ where: { space_id: spaceId }, include: { credit_cards: true }, orderBy: [{ created_at: 'asc' }] }), await balances(tx, spaceId)];
      return rows.map((a) => {
        const raw = bal.get(a.ledger_account_id) ?? D(0);
        const debt = isDebt(a.type);
        const shown = debt ? raw.neg() : raw;
        return {
          id: a.id, name: a.name, type: a.type, institution: a.institution, groupName: a.group_name, last4: a.last4, status: a.status, needsReview: a.needs_review, isDebt: debt, balance: text(shown),
          card: a.credit_cards && { limit: text(a.credit_cards.credit_limit), available: text(D(a.credit_cards.credit_limit).minus(shown)), statementDay: a.credit_cards.statement_day },
        };
      });
    });
  }
  @Post('accounts') @Doc('Add an account', NewAccount, { money: true })
  addAccount(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(NewAccount)) body: z.infer<typeof NewAccount>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, body], async () => {
      await requirePermission(tx, spaceId, 'accounts.manage');
      return { id: await createAccount(tx, userId, spaceId, { ...body, openedOn: new Date(body.openedOn) }) };
    }));
  }
  @Get('categories') @Doc('Categories')
  categories(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.asUser(userId, (tx) => tx.transaction_categories.findMany({ where: { space_id: spaceId, archived_at: null }, select: { id: true, name: true, kind: true }, orderBy: { name: 'asc' } }));
  }
  @Post('categories') @Doc('Add a category', NewCategory)
  addCategory(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Body(new Zod(NewCategory)) body: z.infer<typeof NewCategory>) {
    return this.db.asUser(userId, async (tx) => {
      await requirePermission(tx, spaceId, 'budgets.manage');
      return tx.transaction_categories.create({ data: { ...body, space_id: spaceId }, select: { id: true, name: true, kind: true } });
    });
  }

  @Get('transactions') @Doc('Transactions, newest first')
  list(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Query(new Zod(List)) q: z.infer<typeof List>) {
    return this.db.asUser(userId, async (tx) => {
      const start = q.month ? monthStart(q.month) : undefined;
      const end = start && new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      const account = q.accountId ? await tx.accounts.findFirst({ where: { id: q.accountId, space_id: spaceId } }) : undefined;
      const rows = await tx.transactions.findMany({
        where: {
          space_id: spaceId, status: 'posted', occurred_at: start && { gte: start, lt: end }, number: q.before ? { lt: BigInt(q.before) } : undefined,
          description: q.q ? { contains: q.q, mode: 'insensitive' } : undefined, transaction_entries: account ? { some: { ledger_account_id: account.ledger_account_id } } : undefined,
        },
        include: { transaction_entries: { include: { ledger_accounts: { include: { accounts: true } }, transaction_categories: true } }, other_transactions: { select: { id: true } } },
        orderBy: { number: 'desc' }, take: q.limit,
      });
      return rows.map((t) => {
        const accounts = t.transaction_entries.filter((e) => e.ledger_accounts.accounts);
        return {
          id: t.id, number: Number(t.number), type: t.type, description: t.description, notes: t.notes, on: t.occurred_at.toISOString().slice(0, 10), amount: text(t.amount), needsReview: t.needs_review,
          category: t.transaction_entries.find((e) => e.transaction_categories)?.transaction_categories?.name ?? null,
          from: accounts.find((e) => D(e.amount).lt(0))?.ledger_accounts.accounts?.name ?? null, to: accounts.find((e) => D(e.amount).gt(0))?.ledger_accounts.accounts?.name ?? null,
          reversed: t.other_transactions !== null, isReversal: t.reverses_id !== null,
        };
      });
    });
  }
  @Post('transactions') @Doc('Record an expense, income or transfer', NewTransaction, { money: true })
  add(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(NewTransaction)) body: z.infer<typeof NewTransaction>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, body], async () => ({ id: await record(tx, userId, spaceId, body) })));
  }
  @Post('transactions/:id/reverse') @Doc('Undo a transaction with an opposite one', Reverse, { money: true })
  reverse(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) txId: string, @IdempotencyKey() key: string, @Body(new Zod(Reverse)) body: z.infer<typeof Reverse>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, txId, body], async () => {
      await requirePermission(tx, spaceId, 'transactions.reverse');
      const old = await tx.transactions.findFirst({ where: { id: txId, space_id: spaceId, status: 'posted' }, include: { transaction_entries: true, other_transactions: true, savings_movements: true, transfers_transfers_from_transaction_idTotransactions: true, transfers_transfers_to_transaction_idTotransactions: true } });
      if (!old) throw new NotFoundException('Transaction not found');
      if (old.other_transactions) throw new BadRequestException('This was already reversed');
      if (old.reverses_id) throw new BadRequestException('A reversal cannot itself be reversed. Record it again instead.');
      if (old.transfers_transfers_from_transaction_idTotransactions || old.transfers_transfers_to_transaction_idTotransactions) throw new BadRequestException('Money sent between family and personal cannot be reversed from one side. Send it back instead.');
      const newId = await post(tx, {
        spaceId, userId, type: 'reversal', description: `Reversed: ${old.description}`, notes: body.reason, on: new Date(), reversesId: old.id,
        entries: old.transaction_entries.map((e) => ({ ledgerId: e.ledger_account_id, amount: D(e.amount).neg(), categoryId: e.category_id })),
      });
      for (const m of old.savings_movements) await tx.savings_movements.createMany({ data: [{ space_id: spaceId, goal_id: m.goal_id, kind: 'correction', amount: D(m.amount).neg().toString(), reason: body.reason, transaction_id: newId, created_by: userId }] });
      return { id: newId };
    }));
  }

  @Get('summary') @Doc('Totals for a month')
  summary(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Query(new Zod(Month)) q: z.infer<typeof Month>) {
    return this.db.asUser(userId, async (tx) => {
      await requirePermission(tx, spaceId, 'finance.view');
      const start = monthStart(q.month);
      const first = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 5, 1));
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      const flow = await tx.$queryRaw<{ m: string; code: string; total: string }[]>`
        select to_char(t.occurred_at at time zone 'UTC', 'YYYY-MM') m, l.code, sum(e.amount)::text total from transaction_entries e
        join transactions t on t.id = e.transaction_id join ledger_accounts l on l.id = e.ledger_account_id
        where e.space_id = ${spaceId}::uuid and t.status = 'posted' and l.code in ('income','expense') and t.occurred_at >= ${first} and t.occurred_at < ${end} group by 1, 2`;
      const cats = await tx.$queryRaw<{ name: string; total: string }[]>`
        select c.name, sum(e.amount)::text total from transaction_entries e join transactions t on t.id = e.transaction_id join transaction_categories c on c.id = e.category_id
        where e.space_id = ${spaceId}::uuid and t.status = 'posted' and c.kind = 'expense' and t.occurred_at >= ${start} and t.occurred_at < ${end} group by 1 having sum(e.amount) <> 0 order by sum(e.amount) desc`;
      const [accounts, bal] = [await tx.accounts.findMany({ where: { space_id: spaceId } }), await balances(tx, spaceId)];
      const sum = (pick: (type: string) => boolean) => accounts.filter((a) => pick(a.type)).reduce((s, a) => s.plus(bal.get(a.ledger_account_id) ?? 0), D(0));
      const at = (m: string, code: string) => D(flow.find((f) => f.m === m && f.code === code)?.total ?? 0).times(code === 'income' ? -1 : 1);
      const months = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
      return {
        income: text(at(q.month, 'income')), expense: text(at(q.month, 'expense')),
        available: text(sum((t) => ['cash', 'savings', 'current', 'wallet', 'other'].includes(t))), owedToUs: text(sum((t) => t === 'owed_to_us')), committees: text(sum((t) => t === 'committee')),
        investments: text(sum((t) => t === 'investment')), cardsDue: text(sum(isDebt).neg()), netWorth: text(sum((t) => t !== 'savings_used')),
        months: months.map((m) => ({ month: m, income: text(at(m, 'income')), expense: text(at(m, 'expense')) })), categories: cats.map((c) => ({ name: c.name, amount: text(c.total) })),
      };
    });
  }

  @Post('allotments') @Doc("Give a member family money for their personal use. The family sees the amount given, never how it is spent.", Allot, { money: true })
  allot(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(Allot)) body: z.infer<typeof Allot>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, body], async () => {
      await requirePermission(tx, spaceId, 'withdrawals.approve');
      const from = await openAccount(tx, spaceId, body.accountId);
      const [to] = await tx.$queryRaw<{ space: string | null; name: string }[]>`select member_personal_space(${body.memberId}::uuid, ${spaceId}::uuid) space, display_name as name from family_members where id = ${body.memberId}::uuid`;
      if (!to?.space) throw new BadRequestException('This person needs to join with their own login first');
      const amount = D(body.amount);
      const txId = await post(tx, { spaceId, userId, type: 'transfer', description: `Allotted to ${to.name}`, notes: body.note, on: new Date(body.on), entries: [{ ledgerId: await systemLedger(tx, spaceId, 'between_spaces'), amount }, { ledgerId: from.ledger_account_id, amount: amount.neg() }] });
      await tx.transfers.createMany({ data: [{ kind: 'allotment', from_space_id: spaceId, to_space_id: to.space, amount: amount.toString(), from_transaction_id: txId, status: 'awaiting_recipient' }] });
      return { id: txId };
    }));
  }
  @Get('incoming') @Doc('Money sent to you that you have not placed in an account yet')
  incoming(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.asUser(userId, async (tx) => (await tx.transfers.findMany({ where: { to_space_id: spaceId, status: 'awaiting_recipient' }, orderBy: { created_at: 'asc' } })).map((t) => ({ id: t.id, kind: t.kind, amount: text(t.amount), on: t.created_at })));
  }
  @Post('incoming/:id/accept') @Doc('Place received money in one of your accounts', AcceptMoney, { money: true })
  accept(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) transferId: string, @IdempotencyKey() key: string, @Body(new Zod(AcceptMoney)) body: z.infer<typeof AcceptMoney>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, transferId, body], async () => {
      const account = await openAccount(tx, spaceId, body.accountId);
      const claimed = await tx.transfers.updateMany({ where: { id: transferId, to_space_id: spaceId, status: 'awaiting_recipient' }, data: { status: 'complete' } });
      if (claimed.count === 0) throw new BadRequestException('This was already accepted');
      const transfer = await tx.transfers.findUniqueOrThrow({ where: { id: transferId } });
      const amount = D(transfer.amount);
      const txId = await post(tx, { spaceId, userId, type: 'transfer', description: 'Received from family', on: new Date(), entries: [{ ledgerId: account.ledger_account_id, amount }, { ledgerId: await systemLedger(tx, spaceId, 'between_spaces'), amount: amount.neg() }] });
      await tx.transfers.update({ where: { id: transferId }, data: { to_transaction_id: txId } });
      await audit(tx, userId, spaceId, 'accepted', 'transfer', transferId, { amount: amount.toString() });
      return { id: txId };
    }));
  }
}
