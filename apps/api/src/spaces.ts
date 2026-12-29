import type { ClientSession } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { dec, type Db } from './db.js';
import type { Ledger, Space } from './schema.js';

/** Book-keeping ledgers every space needs. People never see these by name. */
const SYSTEM = { income: 'income', expense: 'expense', opening: 'equity', between_spaces: 'equity' } as const satisfies Record<string, Ledger['class']>;
export type SystemLedger = keyof typeof SYSTEM;
export const systemLedger = (spaceId: string, code: SystemLedger) => `${spaceId}:${code}`;
const EXPENSES = ['Home', 'Kitchen', 'Bills', 'Transport', 'Health', 'Education', 'Shopping', 'Entertainment', 'Gifts & events', 'EMI & insurance', 'Donation', 'Other'];
const INCOMES = ['Salary', 'Interest', 'Refund', 'Other income'];

export async function createSpace(db: Db, session: ClientSession, owner: { familyId: string } | { ownerUserId: string }, currency = 'INR', timezone = 'Asia/Kolkata') {
  const spaceId = randomUUID();
  const base = { _id: spaceId, currency, timezone, lastNumber: 0, createdAt: new Date() };
  const space: Space = 'familyId' in owner ? { ...base, kind: 'family', familyId: owner.familyId, ownerUserId: null } : { ...base, kind: 'personal', familyId: null, ownerUserId: owner.ownerUserId };
  await db.raw('spaces').insertOne(space, { session });
  await db.raw('ledgers').insertMany((Object.keys(SYSTEM) as SystemLedger[]).map((code) => ({ _id: systemLedger(spaceId, code), spaceId, class: SYSTEM[code], balance: dec(0) })), { session });
  const category = (kind: 'income' | 'expense') => (name: string) => ({ _id: randomUUID(), spaceId, name, kind, archivedAt: null });
  await db.raw('categories').insertMany([...EXPENSES.map(category('expense')), ...INCOMES.map(category('income'))], { session });
  return space;
}
