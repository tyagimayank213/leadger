import { BadRequestException, Body, Controller, Inject, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Db } from './db.js';
import { Doc, IdempotencyKey, UserId, Zod, day, id, month, name } from './http.js';
import { D, createAccounts, dec, opening, postAll, text, total } from './ledger.js';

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
    return this.db.write(userId, spaceId, 'accounts.manage', async (book) => {
      await book.nextNumbers(0); // two imports at once cannot both find the space empty
      if (await book.accounts.count()) throw new BadRequestException('This space already has accounts. Import only works on an empty one.');
      for (const a of file.accounts) {
        const sum = total(a.history.map((h) => h.amount));
        if (a.history.length && a.opening && !sum.eq(a.opening)) throw new BadRequestException(`${a.name}: entries add up to ${text(sum)}, but the total says ${text(a.opening)}`);
      }
      const ids = await createAccounts(book, file.accounts.map((a) => ({ ...a, opening: a.history.length ? undefined : a.opening, openedOn: file.asOf })));
      const accountId = new Map(file.accounts.map((a, i) => [a.key, ids[i]!]));
      await postAll(book, file.accounts.flatMap((a, i) => a.history.filter((h) => !D(h.amount).isZero()).map((h) => opening(book, ids[i]!, D(h.amount), h.description, h.on, a.needsReview))));

      const by = { createdBy: userId, createdAt: new Date() };
      const pots = await book.pots.addAll(file.pots.map((p, sort) => ({ name: p.name, groupName: p.groupName ?? null, target: null, targetDate: null, needsReview: p.needsReview, archivedAt: null, createdAt: by.createdAt, sort, rev: 0 })));
      await book.movements.addAll(file.pots.map((p, i) => ({ potId: pots[i]!._id, kind: 'opening' as const, amount: dec(p.amount), reason: 'Imported', ...by })));
      await book.expected.addAll(file.expected.map((e) => ({ name: e.name, groupName: e.groupName ?? null, kind: e.kind, amount: dec(e.amount), dueOn: e.dueOn ?? null, needsReview: e.needsReview })));

      const categories = await book.categories.all();
      const plan = file.plan.map((i) => ({ ...i, _id: randomUUID() }));
      await book.planItems.addAll(plan.map((i, sort) => ({ _id: i._id, section: i.section, name: i.name, kind: i.kind, payMethod: i.payMethod ?? null, amount: dec(i.amount), categoryId: categories.find((c) => c.name === i.category)?._id ?? null, potId: null, sort, archivedAt: null, rev: 0 })));
      await book.planPayments.addAll(plan.flatMap((i) => i.paid.map((p) => ({ planItemId: i._id, month: p.month, amount: dec(p.amount), planned: dec(i.amount), paidOn: p.on ?? null, transactionId: null, movementId: null, imported: true, reversed: false, ...by }))));

      const commitments = await book.commitments.addAll(file.commitments.map((c) => ({
        name: c.name, kind: c.kind, startsOn: c.startsOn, endsOn: c.endsOn, monthly: dec(c.monthly), instalments: c.instalments, paidBefore: c.paidBefore, payout: c.payout ? dec(c.payout) : null, needsReview: c.needsReview,
        planItemId: plan.find((i) => i.key === c.planKey)?._id ?? null, accountId: accountId.get(c.accountKey ?? '') ?? null,
      })));
      await book.commitmentPayments.addAll(file.commitments.flatMap((c, i) => c.payments.map((p) => ({ commitmentId: commitments[i]!._id, dueOn: p.on, amount: dec(p.amount), transactionId: null, reversed: false }))));
      const counts = { accounts: file.accounts.length, pots: file.pots.length, planLines: file.plan.length, commitments: file.commitments.length, historyRows: file.accounts.reduce((n, a) => n + a.history.length, 0) };
      await book.audit('imported', 'space', spaceId, counts);
      return counts;
    }, { key, input: ['import', file] });
  }
}
