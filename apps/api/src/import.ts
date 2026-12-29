import { BadRequestException, Body, Controller, Inject, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Db } from './db.js';
import { Doc, IdempotencyKey, UserId, Zod, day, id, month, name, once } from './http.js';
import { D, audit, createAccount, monthStart, post, systemLedger, text } from './ledger.js';
import { requirePermission } from './money.js';

const exact = z.string().regex(/^-?\d{1,13}(\.\d{1,4})?$/);
const positive = exact.refine((v) => Number(v) > 0);
const flag = z.boolean().default(false);
const group = z.string().trim().max(80).optional();
/** A neutral format. Nothing here knows about any particular family's spreadsheet. */
export const ImportFile = z.object({
  format: z.literal('familyflow-import-1'), asOf: day,
  accounts: z.array(z.object({ key: z.string().max(80), name, type: z.enum(['cash', 'savings', 'current', 'credit_card', 'wallet', 'investment', 'owed_to_us', 'savings_used', 'committee', 'other']), groupName: group, institution: group, opening: exact.optional(), needsReview: flag,
    card: z.object({ limit: positive, statementDay: z.number().int().min(1).max(31) }).optional(), history: z.array(z.object({ on: day, description: name, amount: exact })).max(5000).default([]) })).max(200),
  pots: z.array(z.object({ name, groupName: group, amount: positive, needsReview: flag })).max(300),
  expected: z.array(z.object({ name, groupName: group, kind: z.enum(['expected', 'other_group']), amount: positive, dueOn: day.optional(), needsReview: flag })).max(100),
  plan: z.array(z.object({ key: z.string().max(80), section: z.enum(['salary', 'expense']), name, kind: z.enum(['bill', 'running', 'commitment', 'saving', 'transfer']), payMethod: z.enum(['cash', 'online']).optional(), amount: exact, category: z.string().max(80).optional(),
    paid: z.array(z.object({ month, amount: positive, on: day.optional() })).max(120).default([]) })).max(300),
  commitments: z.array(z.object({ name, kind: z.enum(['loan', 'instalment', 'committee']), startsOn: day, endsOn: day, monthly: positive, instalments: z.number().int().positive(), paidBefore: z.number().int().min(0), payout: positive.optional(), planKey: z.string().optional(), accountKey: z.string().optional(), needsReview: flag,
    payments: z.array(z.object({ on: day, amount: positive })).max(600).default([]) })).max(100),
});

@ApiTags('Import') @Controller('spaces/:spaceId/import')
export class ImportController {
  constructor(@Inject(Db) private readonly db: Db) {}
  @Post() @Doc('Start a new space from an existing record', ImportFile, { money: true })
  run(@UserId() userId: string, @Param('spaceId', new Zod(id)) spaceId: string, @IdempotencyKey() key: string, @Body(new Zod(ImportFile)) file: z.infer<typeof ImportFile>) {
    return this.db.asUser(userId, (tx) => once(tx, userId, key, [spaceId, file], async () => {
      await requirePermission(tx, spaceId, 'accounts.manage');
      if (await tx.accounts.count({ where: { space_id: spaceId } })) throw new BadRequestException('This space already has accounts. Import only works on an empty one.');
      const asOf = new Date(file.asOf);
      const opening = await systemLedger(tx, spaceId, 'opening');
      const accountIds = new Map<string, string>();
      for (const a of file.accounts) {
        const accountId = await createAccount(tx, userId, spaceId, { ...a, opening: a.history.length ? undefined : a.opening, openedOn: asOf });
        accountIds.set(a.key, accountId);
        if (!a.history.length) continue;
        const { ledger_account_id } = await tx.accounts.findUniqueOrThrow({ where: { id: accountId } });
        for (const h of a.history) {
          const amount = D(h.amount);
          if (amount.isZero()) continue;
          await post(tx, { spaceId, userId, type: 'opening', description: h.description, on: new Date(h.on), needsReview: a.needsReview, entries: [{ ledgerId: ledger_account_id, amount }, { ledgerId: opening, amount: amount.neg() }] });
        }
        if (a.opening) {
          const total = a.history.reduce((s, h) => s.plus(h.amount), D(0));
          if (!total.eq(a.opening)) throw new BadRequestException(`${a.name}: entries add up to ${text(total)}, but the total says ${text(a.opening)}`);
        }
      }
      for (const p of file.pots) {
        const pot = await tx.savings_goals.create({ data: { space_id: spaceId, name: p.name, group_name: p.groupName, needs_review: p.needsReview } });
        await tx.savings_movements.createMany({ data: [{ space_id: spaceId, goal_id: pot.id, kind: 'opening', amount: p.amount, reason: 'Imported', created_by: userId }] });
      }
      if (file.expected.length) await tx.expected_money.createMany({ data: file.expected.map((e) => ({ space_id: spaceId, name: e.name, group_name: e.groupName, kind: e.kind, amount: e.amount, due_on: e.dueOn && new Date(e.dueOn), needs_review: e.needsReview })) });
      const categories = await tx.transaction_categories.findMany({ where: { space_id: spaceId } });
      const planIds = new Map<string, string>();
      for (const [sort, i] of file.plan.entries()) {
        const row = await tx.plan_items.create({ data: { space_id: spaceId, section: i.section, name: i.name, kind: i.kind, pay_method: i.payMethod, amount: i.amount, sort, category_id: categories.find((c) => c.name === i.category)?.id } });
        planIds.set(i.key, row.id);
        if (i.paid.length) await tx.plan_payments.createMany({ data: i.paid.map((p) => ({ space_id: spaceId, plan_item_id: row.id, month: monthStart(p.month), amount: p.amount, planned_amount: i.amount, paid_on: p.on && new Date(p.on), imported: true, created_by: userId })) });
      }
      for (const c of file.commitments) {
        const row = await tx.commitments.create({ data: { space_id: spaceId, name: c.name, kind: c.kind, starts_on: new Date(c.startsOn), ends_on: new Date(c.endsOn), monthly_amount: c.monthly, instalments: c.instalments, paid_before: c.paidBefore, payout_amount: c.payout, needs_review: c.needsReview, plan_item_id: c.planKey && planIds.get(c.planKey), account_id: c.accountKey && accountIds.get(c.accountKey) } });
        if (c.payments.length) await tx.commitment_payments.createMany({ data: c.payments.map((p) => ({ space_id: spaceId, commitment_id: row.id, due_on: new Date(p.on), amount_paid: p.amount })) });
      }
      const counts = { accounts: file.accounts.length, pots: file.pots.length, planLines: file.plan.length, commitments: file.commitments.length, historyRows: file.accounts.reduce((n, a) => n + a.history.length, 0) };
      await audit(tx, userId, spaceId, 'imported', 'space', spaceId, counts);
      return counts;
    }));
  }
}
