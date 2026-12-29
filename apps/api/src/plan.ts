import { BadRequestException, Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Decimal } from 'decimal.js';
import { z } from 'zod';
import { Db, type Book } from './db.js';
import { Doc, IdempotencyKey, UserId, Zod, day, id, money, month, name } from './http.js';
import { D, balances, dec, openAccount, post, text, total } from './ledger.js';
import type { PlanPayment } from './schema.js';
import { systemLedger } from './spaces.js';

const KINDS = ['bill', 'running', 'commitment', 'saving', 'transfer'] as const;
const NewItem = z.object({ section: z.enum(['salary', 'expense']), name, kind: z.enum(KINDS), payMethod: z.enum(['cash', 'online']).optional(), amount: money, categoryId: id.optional() });
const ChangeItem = z.object({ name: name.optional(), amount: money.optional(), archived: z.boolean().optional() });
const Pay = z.object({ month, amount: money, accountId: id.optional(), on: day });
const Month = z.object({ month });
const Move = z.object({ kind: z.enum(['deposit', 'withdrawal', 'return']), amount: money, reason: z.string().trim().max(200).optional() }).refine((v) => v.kind !== 'withdrawal' || !!v.reason, { message: 'Say what the money is for', path: ['reason'] });
const NewPot = z.object({ name, groupName: z.string().trim().max(80).optional(), target: money.optional(), targetDate: day.optional() });

const groupBy = <T>(rows: T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.get(key(r))?.push(r) ?? groups.set(key(r), [r]);
  return (k: string) => groups.get(k) ?? [];
};

@ApiTags('Monthly plan') @Controller('spaces/:spaceId/plan')
export class PlanController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get() @Doc('The plan for a month: planned, paid and left')
  plan(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Query(new Zod(Month)) q: z.infer<typeof Month>) {
    return this.db.read(userId, spaceId, async (book) => {
      const [items, payments, committees] = await Promise.all([
        book.planItems.all({}, { sort: { sort: 1 } }), book.planPayments.all({ month: q.month, reversed: false }, { sort: { createdAt: 1 } }), book.commitments.all({ kind: 'committee' }),
      ]);
      const paidFor = groupBy(payments, (p) => p.planItemId);
      const rows = items.map((i) => {
        const live = paidFor(i._id);
        const isCommittee = committees.some((c) => c.planItemId === i._id);
        const paid = total(live.map((p) => p.amount));
        const planned = D(live[0]?.planned ?? i.amount);
        const left = i.kind === 'running' ? planned.minus(paid) : live.length ? D(0) : planned;
        // Paying less than planned into a committee is a discount, not money still owed.
        const saved = isCommittee && live.length ? planned.minus(paid) : D(0);
        return { archived: i.archivedAt !== null, hasPayments: live.length > 0, id: i._id, section: i.section, name: i.name, kind: i.kind, payMethod: i.payMethod, isCommittee, planned, paid, left, saved, done: left.lte(0) && live.length > 0, paidOn: live.at(-1)?.paidOn ?? null };
      }).filter((r) => !r.archived || r.hasPayments);
      const add = (section: string, f: (r: (typeof rows)[number]) => Decimal) => text(total(rows.filter((r) => r.section === section).map(f)));
      const totals = (section: string) => ({ planned: add(section, (r) => r.planned), paid: add(section, (r) => r.paid), left: add(section, (r) => r.left) });
      return { month: q.month, salary: totals('salary'), expense: totals('expense'), items: rows.map(({ archived, hasPayments, ...r }) => ({ ...r, planned: text(r.planned), paid: text(r.paid), left: text(r.left), saved: text(r.saved) })) };
    });
  }

  @Post() @Doc('Add a line to the monthly plan', NewItem)
  add(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Body(new Zod(NewItem)) body: z.infer<typeof NewItem>) {
    return this.db.write(userId, spaceId, 'budgets.manage', async (book) => {
      if (body.categoryId) await book.categories.get(body.categoryId, 'Category not found');
      const [last] = await book.planItems.all({}, { sort: { sort: -1 }, limit: 1 });
      const row = await book.planItems.add({ section: body.section, name: body.name, kind: body.kind, payMethod: body.payMethod ?? null, amount: dec(body.amount), categoryId: body.categoryId ?? null, potId: null, sort: (last?.sort ?? 0) + 1, archivedAt: null, rev: 0 });
      await book.audit('added', 'plan_item', row._id, body);
      return { id: row._id };
    });
  }
  @Patch(':id') @Doc('Change a plan line. Months already paid keep their old planned amount.', ChangeItem)
  change(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) itemId: string, @Body(new Zod(ChangeItem)) body: z.infer<typeof ChangeItem>) {
    return this.db.write(userId, spaceId, 'budgets.manage', async (book) => {
      await book.planItems.hold(itemId, 'Plan line not found');
      await book.planItems.set({ _id: itemId }, { name: body.name, amount: body.amount === undefined ? undefined : dec(body.amount), archivedAt: body.archived === undefined ? undefined : body.archived ? new Date() : null });
      await book.audit('changed', 'plan_item', itemId, body);
      return { ok: true };
    });
  }

  @Post(':id/pay') @Doc('Mark a plan line as paid (or received). This records the real movement of money.', Pay, { money: true })
  pay(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) itemId: string, @IdempotencyKey() key: string, @Body(new Zod(Pay)) body: z.infer<typeof Pay>) {
    return this.db.write(userId, spaceId, 'transactions.create', (book) => this.record(book, itemId, body), { key, input: ['pay', itemId, body] });
  }

  private async record(book: Book, itemId: string, body: z.infer<typeof Pay>) {
    const item = await book.planItems.hold(itemId, 'Plan line not found'); // two taps at once cannot both pay
    const live = await book.planPayments.all({ planItemId: itemId, month: body.month, reversed: false }, { sort: { createdAt: 1 } });
    if (item.kind !== 'running' && live.length) throw new BadRequestException('This is already marked as paid for the month');
    const amount = D(body.amount);
    const save = (link: Partial<Pick<PlanPayment, 'transactionId' | 'movementId'>>) => book.planPayments.add({
      planItemId: itemId, month: body.month, amount: dec(amount), planned: live[0]?.planned ?? item.amount, paidOn: body.on, transactionId: null, movementId: null, ...link, imported: false, reversed: false, createdBy: book.userId, createdAt: new Date(),
    });

    if (item.kind === 'saving') { // setting money aside does not move it out of the bank
      let potId = item.potId;
      if (!potId) {
        potId = (await book.pots.add({ name: item.name, groupName: null, target: null, targetDate: null, needsReview: false, archivedAt: null, createdAt: new Date(), sort: await book.pots.count(), rev: 0 }))._id;
        await book.planItems.set({ _id: itemId }, { potId });
      }
      await book.pots.hold(potId, 'Pot not found');
      const move = await book.movements.add({ potId, kind: 'deposit', amount: dec(amount), reason: `${item.name} ${body.month}`, createdBy: book.userId, createdAt: new Date() });
      await save({ movementId: move._id });
      return { id: move._id };
    }
    if (!body.accountId) throw new BadRequestException('Choose an account');
    const account = await openAccount(book, body.accountId);
    const commitment = await book.commitments.one({ planItemId: itemId });
    const committee = commitment?.kind === 'committee' && commitment.accountId;
    const income = item.section === 'salary';
    let categoryId: string | null = null;
    if (!committee) {
      const fallback = income ? 'Salary' : item.kind === 'commitment' ? 'EMI & insurance' : 'Home';
      categoryId = item.categoryId ?? (await book.categories.one({ name: fallback, kind: income ? 'income' : 'expense' }))?._id ?? null;
      if (!categoryId) throw new BadRequestException('Choose a category for this line first');
    }
    const sign = income ? -1 : 1;
    const txId = await post(book, {
      type: income ? 'income' : committee ? 'committee' : item.kind === 'commitment' ? 'loan_payment' : 'expense', description: item.name, on: body.on,
      entries: [{ ledgerId: committee || systemLedger(book.space._id, income ? 'income' : 'expense'), amount: amount.times(sign), categoryId }, { ledgerId: account._id, amount: amount.times(-sign) }],
    });
    await save({ transactionId: txId });
    if (commitment && !income) await book.commitmentPayments.add({ commitmentId: commitment._id, dueOn: `${body.month}-01`, amount: dec(amount), transactionId: txId, reversed: false });
    return { id: txId };
  }
}

@ApiTags('Savings and commitments') @Controller('spaces/:spaceId')
export class SavingsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get('savings') @Doc('What the money is for, and where it is')
  savings(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.read(userId, spaceId, async (book) => {
      const [pots, places, expected, bal, saved] = await Promise.all([
        book.pots.all({ archivedAt: null }, { sort: { sort: 1 } }), book.accounts.all({ status: 'active', type: { $nin: ['credit_card', 'committee'] } }, { sort: { sort: 1 } }), book.expected.all(), balances(book),
        book.movements.sum<{ _id: string; total: string }>({}, [{ $group: { _id: '$potId', total: { $sum: '$amount' } } }, { $set: { total: { $toString: '$total' } } }]),
      ]);
      const inPot = new Map(saved.map((s) => [s._id, s.total]));
      const names = [...new Set([...pots, ...places, ...expected].map((x) => x.groupName))];
      const groups = names.map((groupName) => {
        const p = pots.filter((x) => x.groupName === groupName).map((x) => ({ id: x._id, name: x.name, amount: D(inPot.get(x._id)), target: x.target && text(x.target), needsReview: x.needsReview }));
        const w = [
          ...places.filter((x) => x.groupName === groupName).map((x) => ({ id: x._id, name: x.name, kind: x.type, amount: bal.get(x._id) ?? D(0), needsReview: x.needsReview })),
          ...expected.filter((x) => x.groupName === groupName).map((x) => ({ id: x._id, name: x.name, kind: x.kind as string, amount: D(x.amount), needsReview: x.needsReview })),
        ];
        const setAside = total(p.map((x) => x.amount));
        const found = total(w.map((x) => x.amount));
        return { name: groupName, setAside: text(setAside), found: text(found), difference: text(found.minus(setAside)), pots: p.map((x) => ({ ...x, amount: text(x.amount) })), places: w.map((x) => ({ ...x, amount: text(x.amount) })) };
      });
      const of = (kind: string) => total(expected.filter((x) => x.kind === kind).map((x) => x.amount));
      return { total: text(total(groups.map((g) => g.setAside)).minus(of('other_group'))), stillToCome: text(of('expected')), groups };
    });
  }
  @Post('savings') @Doc('Create a savings pot', NewPot)
  addPot(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Body(new Zod(NewPot)) body: z.infer<typeof NewPot>) {
    return this.db.write(userId, spaceId, 'budgets.manage', async (book) => ({
      id: (await book.pots.add({ name: body.name, groupName: body.groupName ?? null, target: body.target ? dec(body.target) : null, targetDate: body.targetDate ?? null, needsReview: false, archivedAt: null, createdAt: new Date(), sort: await book.pots.count(), rev: 0 }))._id,
    }));
  }
  @Get('savings/:id/movements') @Doc('History of a pot')
  history(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) potId: string) {
    return this.db.read(userId, spaceId, async (book) => (await book.movements.all({ potId }, { sort: { createdAt: -1 }, limit: 200 })).map((m) => ({ id: m._id, kind: m.kind, amount: text(m.amount), reason: m.reason, at: m.createdAt })));
  }
  @Post('savings/:id/move') @Doc('Add to a pot, use money from it, or put money back', Move, { money: true })
  move(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) potId: string, @IdempotencyKey() key: string, @Body(new Zod(Move)) body: z.infer<typeof Move>) {
    return this.db.write(userId, spaceId, body.kind === 'withdrawal' ? 'withdrawals.approve' : 'transactions.create', async (book) => {
      await book.pots.hold(potId, 'Pot not found'); // two withdrawals at once cannot both use the same money
      const history = await book.movements.all({ potId });
      const amount = D(body.amount);
      const inPot = total(history.map((m) => m.amount));
      const takenOut = total(history.filter((m) => m.kind === 'withdrawal' || m.kind === 'return').map((m) => m.amount)).neg();
      if (body.kind === 'withdrawal' && amount.gt(inPot)) throw new BadRequestException(`Only ₹${text(inPot)} is in this pot`);
      if (body.kind === 'return' && amount.gt(takenOut)) throw new BadRequestException('That is more than was taken out. Add it as new savings instead.');
      const row = await book.movements.add({ potId, kind: body.kind, amount: dec(body.kind === 'withdrawal' ? amount.neg() : amount), reason: body.reason ?? null, createdBy: userId, createdAt: new Date() });
      await book.audit(body.kind, 'savings', potId, { amount: body.amount });
      return { id: row._id };
    }, { key, input: ['move', potId, body] });
  }

  @Get('commitments') @Doc('EMIs, loans and committees')
  commitments(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.read(userId, spaceId, async (book) => {
      const [rows, payments] = await Promise.all([book.commitments.all({}, { sort: { endsOn: 1 } }), book.commitmentPayments.all({ reversed: false }, { sort: { dueOn: 1 } })]);
      const paidFor = groupBy(payments, (p) => p.commitmentId);
      return rows.map((c) => {
        const live = paidFor(c._id);
        const count = Math.min(c.instalments, c.paidBefore + live.length);
        const paid = D(c.monthly).times(c.paidBefore).plus(total(live.map((p) => p.amount)));
        return {
          id: c._id, name: c.name, kind: c.kind, startsOn: c.startsOn, endsOn: c.endsOn, monthly: text(c.monthly), instalments: c.instalments, paidCount: count, leftCount: c.instalments - count,
          paid: text(paid), left: text(D(c.monthly).times(c.instalments - count)), payout: c.payout && text(c.payout), saved: c.kind === 'committee' ? text(D(c.monthly).times(count).minus(paid)) : null, needsReview: c.needsReview,
        };
      });
    });
  }
}
