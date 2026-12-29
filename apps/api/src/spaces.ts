import type { Tx } from './db.js';

/** Book-keeping accounts every space needs. People never see these by name. */
const SYSTEM = [['income', 'income'], ['expense', 'expense'], ['opening', 'equity'], ['between_spaces', 'equity']] as const;
const EXPENSES = ['Home', 'Kitchen', 'Bills', 'Transport', 'Health', 'Education', 'Shopping', 'Entertainment', 'Gifts & events', 'EMI & insurance', 'Donation', 'Other'];
const INCOMES = ['Salary', 'Interest', 'Refund', 'Other income'];

export async function createSpace(tx: Tx, data: { kind: 'family'; family_id: string; currency?: string } | { kind: 'personal'; owner_user_id: string }) {
  const space = await tx.spaces.create({ data });
  await tx.ledger_accounts.createMany({ data: SYSTEM.map(([code, cls]) => ({ space_id: space.id, code, name: code, class: cls, currency: space.currency })) });
  await tx.transaction_categories.createMany({
    data: [...EXPENSES.map((name) => ({ space_id: space.id, name, kind: 'expense' })), ...INCOMES.map((name) => ({ space_id: space.id, name, kind: 'income' }))],
  });
  return space;
}
