import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Decimal } from 'decimal.js';
import { z } from 'zod';
import { Db, type Tx } from './db.js';
import { Doc, IdempotencyKey, UserId, Zod, day, id, money, month, name, once } from './http.js';
import { D, audit, monthStart, openAccount, post, systemLedger, text } from './ledger.js';
import { requirePermission } from './money.js';

const KINDS = ['bill', 'running', 'commitment', 'saving', 'transfer'] as const;
const NewItem = z.object({ section: z.enum(['salary', 'expense']), name, kind: z.enum(KINDS), payMethod: z.enum(['cash', 'online']).optional(), amount: money, categoryId: id.optional() });
const ChangeItem = z.object({ name: name.optional(), amount: money.optional(), archived: z.boolean().optional() });
const Pay = z.object({ month, amount: money, accountId: id.optional(), on: day });
const Month = z.object({ month });
const Move = z.object({ kind: z.enum(['deposit', 'withdrawal', 'return']), amount: money, reason: z.string().trim().max(200).optional() }).refine((v) => v.kind !== 'withdrawal' || !!v.reason, { message: 'Say what the money is for', path: ['reason'] });
const NewPot = z.object({ name, groupName: z.string().trim().max(80).optional(), target: money.optional(), targetDate: day.optional() });

@ApiTags('Monthly plan') @Controller('spaces/:spaceId/plan')
export class PlanController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get() @Doc('The plan for a month: planned, paid and left')
  plan(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Query(new Zod(Month)) q: z.infer<typeof Month>) {
    return this.db.asUser(userId, async (tx) => {
      const date = monthStart(q.month);
      const items = await tx.plan_items.findMany({
        where: { space_id: spaceId }, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }],
        include: { plan_payments: { where: { month: date }, include: { transactions: { include: { other_transactions: { select: { id: true } } } } } }, commitments: true },
      });
      const rows = items.map((i) => {
        const live = i.plan_payments.filter((p) => !p.transactions?.other_transactions);
        const paid = live.reduce((s, p) => s.plus(p.amount), D(0));
        const planned = live.length ? D(live[0]!.planned_amount) : D(i.amount);
        const left = i.kind === 'running' ? planned.minus(paid) : live.length ? D(0) : planned;
        // Paying less than planned into a committee is a discount, not money still owed.
        const saved = i.commitments[0]?.kind === 'committee' && live.length ? planned.minus(paid) : D(0);
        return { archived: i.archived_at !== null, hasPayments: live.length > 0, id: i.id, section: i.section, name: i.name, kind: i.kind, payMethod: i.pay_method, isCommittee: i.commitments[0]?.kind === 'committee', planned, paid, left, saved, done: left.lte(0) && live.length > 0, paidOn: live.at(-1)?.paid_on?.toISOString().slice(0, 10) ?? null };
      }).filter((r) => !r.archived || r.hasPayments);
      const total = (section: string, f: (r: (typeof rows)[number]) => Decimal) => text(rows.filter((r) => r.section === section).reduce((s, r) => s.plus(f(r)), D(0)));
      const totals = (section: string) => ({ planned: total(section, (r) => r.planned), paid: total(section, (r) => r.paid), left: total(section, (r) => r.left) });
      return { month: q.month, salary: totals('salary'), expense: totals('expense'), items: rows.map(({ archived, hasPayments, ...r }) => ({ ...r, planned: text(r.planned), paid: text(r.paid), left: text(r.left), saved: text(r.saved) })) };
    });
  }

  @Post() @Doc('Add a line to the monthly plan', NewItem)
  add(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Body(new Zod(NewItem)) body: z.infer<typeof NewItem>) {
    return this.db.asUser(userId, async (tx) => {
      await requirePermission(tx, spaceId, 'budgets.manage');
      if (body.categoryId) await tx.transaction_categories.findFirstOrThrow({ where: { id: body.categoryId, space_id: spaceId } });
      const last = await tx.plan_items.aggregate({ where: { space_id: spaceId }, _max: { sort: true } });
      const row = await tx.plan_items.create({ data: { space_id: spaceId, section: body.section, name: body.name, kind: body.kind, pay_method: body.payMethod, amount: body.amount, category_id: body.categoryId, sort: (last._max.sort ?? 0) + 1 } });
      await audit(tx, userId, spaceId, 'added', 'plan_item', row.id, body);
      return { id: row.id };
    });
  }
  @Patch(':id') @Doc('Change a plan line. Months already paid keep their old planned amount.', ChangeItem)
  change(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) itemId: string, @Body(new Zod(ChangeItem)) body: z.infer<typeof ChangeItem>) {
    return this.db.asUser(userId, async (tx) => {
      await requirePermission(tx, spaceId, 'budgets.manage');
      const done = await tx.plan_items.updateMany({ where: { id: itemId, space_id: spaceId }, data: { name: body.name, amount: body.amount, archived_at: body.archived === undefined ? undefined : body.archived ? new Date() : null } });
      if (done.count === 0) throw new NotFoundException('Plan line not found');
      await audit(tx, userId, spaceId, 'changed', 'plan_item', itemId, body);
      return { ok: true };
    });
  }

  @Post(':id/pay') @Doc('Mark a plan line as paid (or received). This records the real movement of money.', Pay, { money: true })
  pay(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) itemId: string, @IdempotencyKey() key: string, @Body(new Zod(Pay)) body: z.infer<typeof Pay>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, itemId, body], () => this.record(tx, userId, spaceId, itemId, body)));
  }

  private async record(tx: Tx, userId: string, spaceId: string, itemId: string, body: z.infer<typeof Pay>) {
    await requirePermission(tx, spaceId, 'transactions.create');
    await tx.$queryRaw`select id from plan_items where id = ${itemId}::uuid for update`; // two taps at once cannot both pay
    const item = await tx.plan_items.findFirst({ where: { id: itemId, space_id: spaceId }, include: { commitments: { include: { accounts: true } }, plan_payments: { where: { month: monthStart(body.month) }, include: { transactions: { include: { other_transactions: true } } } } } });
    if (!item) throw new NotFoundException('Plan line not found');
    const live = item.plan_payments.filter((p) => !p.transactions?.other_transactions);
    if (item.kind !== 'running' && live.length) throw new BadRequestException('This is already marked as paid for the month');
    const amount = D(body.amount);
    const on = new Date(`${body.on}T00:00:00Z`);
    const common = { space_id: spaceId, plan_item_id: item.id, month: monthStart(body.month), amount: body.amount, planned_amount: live[0]?.planned_amount ?? item.amount, paid_on: on, created_by: userId };

    if (item.kind === 'saving') { // setting money aside does not move it out of the bank
      const goalId = item.goal_id ?? (await tx.savings_goals.create({ data: { space_id: spaceId, name: item.name } })).id;
      if (!item.goal_id) await tx.plan_items.update({ where: { id: item.id }, data: { goal_id: goalId } });
      const move = await tx.savings_movements.create({ data: { space_id: spaceId, goal_id: goalId, kind: 'deposit', amount: body.amount, reason: `${item.name} ${body.month}`, created_by: userId } });
      await tx.plan_payments.create({ data: { ...common, savings_movement_id: move.id } });
      return { id: move.id };
    }
    if (!body.accountId) throw new BadRequestException('Choose an account');
    const account = await openAccount(tx, spaceId, body.accountId);
    const commitment = item.commitments[0];
    const committee = commitment?.kind === 'committee' ? commitment.accounts : null;
    const income = item.section === 'salary';
    let otherLedger: string;
    let categoryId: string | null = null;
    if (committee) otherLedger = committee.ledger_account_id;
    else {
      otherLedger = await systemLedger(tx, spaceId, income ? 'income' : 'expense');
      const fallback = income ? 'Salary' : item.kind === 'commitment' ? 'EMI & insurance' : 'Home';
      categoryId = item.category_id ?? (await tx.transaction_categories.findFirstOrThrow({ where: { space_id: spaceId, name: fallback } })).id;
    }
    const sign = income ? -1 : 1;
    const txId = await post(tx, {
      spaceId, userId, type: income ? 'income' : committee ? 'committee' : item.kind === 'commitment' ? 'loan_payment' : 'expense', description: item.name, on,
      entries: [{ ledgerId: otherLedger, amount: amount.times(sign), categoryId }, { ledgerId: account.ledger_account_id, amount: amount.times(-sign) }],
    });
    await tx.plan_payments.create({ data: { ...common, transaction_id: txId } });
    if (commitment && !income) await tx.commitment_payments.create({ data: { space_id: spaceId, commitment_id: commitment.id, due_on: monthStart(body.month), amount_paid: body.amount, transaction_id: txId } });
    return { id: txId };
  }
}

@ApiTags('Savings and commitments') @Controller('spaces/:spaceId')
export class SavingsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Get('savings') @Doc('What the money is for, and where it is')
  savings(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.asUser(userId, async (tx) => {
      const pots = await tx.savings_goals.findMany({ where: { space_id: spaceId, archived_at: null }, include: { savings_movements: { select: { amount: true } } }, orderBy: { created_at: 'asc' } });
      const places = await tx.accounts.findMany({ where: { space_id: spaceId, status: 'active', type: { notIn: ['credit_card', 'committee'] } }, include: { ledger_accounts: { include: { account_balances: true } } }, orderBy: { created_at: 'asc' } });
      const expected = await tx.expected_money.findMany({ where: { space_id: spaceId } });
      const names = [...new Set([...pots, ...places, ...expected].map((x) => x.group_name))];
      const add = (list: Decimal[]) => list.reduce((s, v) => s.plus(v), D(0));
      const groups = names.map((groupName) => {
        const p = pots.filter((x) => x.group_name === groupName).map((x) => ({ id: x.id, name: x.name, amount: add(x.savings_movements.map((m) => D(m.amount))), target: x.target_amount && text(x.target_amount), needsReview: x.needs_review }));
        const w = [
          ...places.filter((x) => x.group_name === groupName).map((x) => ({ id: x.id, name: x.name, kind: x.type, amount: D(x.ledger_accounts.account_balances?.balance ?? 0), needsReview: x.needs_review })),
          ...expected.filter((x) => x.group_name === groupName).map((x) => ({ id: x.id, name: x.name, kind: x.kind, amount: D(x.amount), needsReview: x.needs_review })),
        ];
        const setAside = add(p.map((x) => x.amount));
        const found = add(w.map((x) => x.amount));
        return { name: groupName, setAside: text(setAside), found: text(found), difference: text(found.minus(setAside)), pots: p.map((x) => ({ ...x, amount: text(x.amount) })), places: w.map((x) => ({ ...x, amount: text(x.amount) })) };
      });
      const doubled = add(expected.filter((x) => x.kind === 'other_group').map((x) => D(x.amount)));
      return { total: text(add(groups.map((g) => D(g.setAside))).minus(doubled)), stillToCome: text(add(expected.filter((x) => x.kind === 'expected').map((x) => D(x.amount)))), groups };
    });
  }
  @Post('savings') @Doc('Create a savings pot', NewPot)
  addPot(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Body(new Zod(NewPot)) body: z.infer<typeof NewPot>) {
    return this.db.asUser(userId, async (tx) => {
      await requirePermission(tx, spaceId, 'budgets.manage');
      const pot = await tx.savings_goals.create({ data: { space_id: spaceId, name: body.name, group_name: body.groupName, target_amount: body.target, target_date: body.targetDate && new Date(body.targetDate) } });
      return { id: pot.id };
    });
  }
  @Get('savings/:id/movements') @Doc('History of a pot')
  history(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) potId: string) {
    return this.db.asUser(userId, async (tx) => (await tx.savings_movements.findMany({ where: { space_id: spaceId, goal_id: potId }, orderBy: { created_at: 'desc' }, take: 200 })).map((m) => ({ id: m.id, kind: m.kind, amount: text(m.amount), reason: m.reason, at: m.created_at })));
  }
  @Post('savings/:id/move') @Doc('Add to a pot, use money from it, or put money back', Move, { money: true })
  move(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @Param('id', new Zod(id)) potId: string, @IdempotencyKey() key: string, @Body(new Zod(Move)) body: z.infer<typeof Move>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, potId, body], async () => {
      await requirePermission(tx, spaceId, body.kind === 'withdrawal' ? 'withdrawals.approve' : 'transactions.create');
      await tx.$queryRaw`select id from savings_goals where id = ${potId}::uuid for update`;
      const pot = await tx.savings_goals.findFirst({ where: { id: potId, space_id: spaceId }, include: { savings_movements: { select: { amount: true, kind: true } } } });
      if (!pot) throw new NotFoundException('Pot not found');
      const total = (kinds?: string[]) => pot.savings_movements.filter((m) => !kinds || kinds.includes(m.kind)).reduce((s, m) => s.plus(m.amount), D(0));
      const amount = D(body.amount);
      if (body.kind === 'withdrawal' && amount.gt(total())) throw new BadRequestException(`Only ₹${text(total())} is in this pot`);
      if (body.kind === 'return' && amount.gt(total(['withdrawal', 'return']).neg())) throw new BadRequestException('That is more than was taken out. Add it as new savings instead.');
      const row = await tx.savings_movements.create({ data: { space_id: spaceId, goal_id: potId, kind: body.kind, amount: (body.kind === 'withdrawal' ? amount.neg() : amount).toString(), reason: body.reason, created_by: userId } });
      await audit(tx, userId, spaceId, body.kind, 'savings', potId, { amount: body.amount });
      return { id: row.id };
    }));
  }

  @Get('commitments') @Doc('EMIs, loans and committees')
  commitments(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string) {
    return this.db.asUser(userId, async (tx) => {
      const rows = await tx.commitments.findMany({ where: { space_id: spaceId }, include: { commitment_payments: { include: { transactions: { include: { other_transactions: { select: { id: true } } } } }, orderBy: { due_on: 'asc' } } }, orderBy: { ends_on: 'asc' } });
      return rows.map((c) => {
        const live = c.commitment_payments.filter((p) => !p.transactions?.other_transactions);
        const count = Math.min(c.instalments, c.paid_before + live.length);
        const paid = live.reduce((s, p) => s.plus(p.amount_paid), D(c.monthly_amount).times(c.paid_before));
        return {
          id: c.id, name: c.name, kind: c.kind, startsOn: c.starts_on.toISOString().slice(0, 10), endsOn: c.ends_on.toISOString().slice(0, 10), monthly: text(c.monthly_amount), instalments: c.instalments, paidCount: count, leftCount: c.instalments - count,
          paid: text(paid), left: text(D(c.monthly_amount).times(c.instalments - count)), payout: c.payout_amount && text(c.payout_amount), saved: c.kind === 'committee' ? text(D(c.monthly_amount).times(count).minus(paid)) : null, needsReview: c.needs_review,
        };
      });
    });
  }
}
