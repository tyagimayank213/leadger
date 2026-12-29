import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import type { Tx } from './db.js';
import type { Prisma } from './generated/prisma/client.js';

export type Entry = { ledgerId: string; amount: Decimal; categoryId?: string | null };
export const D = (v: Decimal.Value | { toString(): string }) => new Decimal(v.toString());
export const text = (v: Decimal.Value | { toString(): string } | null | undefined) => D(v ?? 0).toDecimalPlaces(2).toFixed(2);
export const monthStart = (m: string) => new Date(`${m}-01T00:00:00Z`);

export async function audit(tx: Tx, userId: string, spaceId: string, action: string, entity: string, entityId: string | null, after: unknown) {
  await tx.audit_logs.createMany({ data: [{ space_id: spaceId, actor_user_id: userId, action, entity, entity_id: entityId, after: after as Prisma.InputJsonValue }] });
}

/** The only door through which money moves. The database refuses to post anything that does not balance. */
export async function post(tx: Tx, input: {
  spaceId: string; userId: string; type: string; description: string; on: Date; entries: Entry[]; notes?: string; reversesId?: string; needsReview?: boolean;
}) {
  const total = input.entries.reduce((sum, e) => (e.amount.gt(0) ? sum.plus(e.amount) : sum), D(0));
  const row = await tx.transactions.create({
    data: {
      space_id: input.spaceId, type: input.type, description: input.description, notes: input.notes, occurred_at: input.on, amount: total.toString(),
      created_by: input.userId, reverses_id: input.reversesId, needs_review: input.needsReview ?? false,
    },
  });
  await tx.transaction_entries.createMany({
    data: input.entries.map((e) => ({ transaction_id: row.id, space_id: input.spaceId, ledger_account_id: e.ledgerId, category_id: e.categoryId ?? null, amount: e.amount.toString() })),
  });
  await tx.transactions.update({ where: { id: row.id }, data: { status: 'posted' } });
  await audit(tx, input.userId, input.spaceId, input.reversesId ? 'reversed' : 'posted', 'transaction', input.reversesId ?? row.id, { type: input.type, amount: total.toString() });
  return row.id;
}

export async function systemLedger(tx: Tx, spaceId: string, code: 'income' | 'expense' | 'opening' | 'between_spaces') {
  const row = await tx.ledger_accounts.findFirst({ where: { space_id: spaceId, code } });
  if (!row) throw new NotFoundException('Space not found');
  return row.id;
}
export async function openAccount(tx: Tx, spaceId: string, accountId: string) {
  const account = await tx.accounts.findFirst({ where: { id: accountId, space_id: spaceId } });
  if (!account) throw new NotFoundException('Account not found');
  if (account.status !== 'active') throw new BadRequestException('This account is closed');
  return account;
}
export const isDebt = (type: string) => type === 'credit_card';

export async function createAccount(tx: Tx, userId: string, spaceId: string, input: {
  name: string; type: string; institution?: string; groupName?: string; last4?: string; opening?: string; openedOn: Date; card?: { limit: string; statementDay: number }; needsReview?: boolean;
}) {
  const id = crypto.randomUUID();
  const ledger = await tx.ledger_accounts.create({ data: { space_id: spaceId, code: `account:${id}`, name: input.name, class: isDebt(input.type) ? 'liability' : 'asset' } });
  await tx.accounts.create({
    data: { id, space_id: spaceId, ledger_account_id: ledger.id, name: input.name, type: input.type, institution: input.institution, group_name: input.groupName, last4: input.last4, opened_on: input.openedOn, needs_review: input.needsReview ?? false },
  });
  if (input.card) await tx.credit_cards.create({ data: { account_id: id, space_id: spaceId, credit_limit: input.card.limit, statement_day: input.card.statementDay } });
  const opening = D(input.opening ?? 0);
  if (!opening.isZero()) {
    const amount = isDebt(input.type) ? opening.neg() : opening; // a card's opening balance is what is owed
    await post(tx, {
      spaceId, userId, type: 'opening', description: `Opening balance: ${input.name}`, on: input.openedOn, needsReview: input.needsReview,
      entries: [{ ledgerId: ledger.id, amount }, { ledgerId: await systemLedger(tx, spaceId, 'opening'), amount: amount.neg() }],
    });
  }
  return id;
}

export async function balances(tx: Tx, spaceId: string) {
  const rows = await tx.account_balances.findMany({ where: { space_id: spaceId } });
  return new Map(rows.map((r) => [r.ledger_account_id, D(r.balance)]));
}
