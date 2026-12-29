import type { Decimal128, IndexDescription } from 'mongodb';

/**
 * What is stored. Money is always Decimal128 (exact), calendar days are 'YYYY-MM-DD' and months 'YYYY-MM'.
 * Everything financial carries the spaceId it belongs to: a family's space or one person's private space.
 */
type Row = { _id: string };
type InSpace = Row & { spaceId: string };
export type User = Row & { email: string; fullName: string; passwordHash: string; failedLogins: number; lockedUntil: Date | null; isSuperAdmin: boolean; status: 'active' | 'suspended' | 'deletion_requested'; createdAt: Date };
export type Session = Row & { userId: string; chain: string; tokenHash: string; expiresAt: Date; rotatedAt: Date | null; revokedAt: Date | null; createdAt: Date };
export type Family = Row & { name: string; currency: string; spaceId: string; createdBy: string; createdAt: Date; rev: number };
export type Member = Row & { familyId: string; userId: string | null; displayName: string; role: RoleName; status: 'active' | 'left'; overrides: { code: string; allowed: boolean }[]; joinedAt: Date };
export type Invitation = Row & { familyId: string; contact: string; role: RoleName; memberId: string | null; codeHash: string; expiresAt: Date; acceptedAt: Date | null; invitedBy: string };
export type Space = Row & { kind: 'family' | 'personal'; familyId: string | null; ownerUserId: string | null; currency: string; timezone: string; lastNumber: number; createdAt: Date };
export type Ledger = InSpace & { class: 'asset' | 'liability' | 'equity' | 'income' | 'expense'; balance: Decimal128 };
export type Account = InSpace & { name: string; type: string; institution: string | null; groupName: string | null; last4: string | null; status: 'active' | 'closed'; needsReview: boolean; card: { limit: Decimal128; statementDay: number } | null; openedOn: string; createdAt: Date; sort: number };
export type Category = InSpace & { name: string; kind: 'income' | 'expense'; archivedAt: Date | null };
export type Transaction = InSpace & {
  number: number; type: string; description: string; notes: string | null; on: string; amount: Decimal128; currency: string; needsReview: boolean;
  entries: { ledgerId: string; amount: Decimal128; categoryId: string | null }[]; reversesId: string | null; reversedById: string | null; crossesSpaces: boolean; createdBy: string; createdAt: Date;
};
export type Transfer = Row & { kind: 'allotment'; fromSpaceId: string; toSpaceId: string; amount: Decimal128; fromTransactionId: string; toTransactionId: string | null; status: 'awaiting_recipient' | 'complete'; createdAt: Date };
export type Pot = InSpace & { name: string; groupName: string | null; target: Decimal128 | null; targetDate: string | null; needsReview: boolean; archivedAt: Date | null; createdAt: Date; sort: number; rev: number };
export type Movement = InSpace & { potId: string; kind: 'opening' | 'deposit' | 'withdrawal' | 'return'; amount: Decimal128; reason: string | null; createdBy: string; createdAt: Date };
export type Expected = InSpace & { name: string; groupName: string | null; kind: 'expected' | 'other_group'; amount: Decimal128; dueOn: string | null; needsReview: boolean };
export type PlanItem = InSpace & { section: 'salary' | 'expense'; name: string; kind: 'bill' | 'running' | 'commitment' | 'saving' | 'transfer'; payMethod: 'cash' | 'online' | null; amount: Decimal128; categoryId: string | null; potId: string | null; sort: number; archivedAt: Date | null; rev: number };
export type PlanPayment = InSpace & { planItemId: string; month: string; amount: Decimal128; planned: Decimal128; paidOn: string | null; transactionId: string | null; movementId: string | null; imported: boolean; reversed: boolean; createdBy: string; createdAt: Date };
export type Commitment = InSpace & { name: string; kind: 'loan' | 'instalment' | 'committee'; startsOn: string; endsOn: string; monthly: Decimal128; instalments: number; paidBefore: number; payout: Decimal128 | null; planItemId: string | null; accountId: string | null; needsReview: boolean };
export type CommitmentPayment = InSpace & { commitmentId: string; dueOn: string; amount: Decimal128; transactionId: string | null; reversed: boolean };
export type Audit = InSpace & { actorUserId: string; action: string; entity: string; entityId: string | null; after: unknown; at: Date };
export type SavedRequest = Row & { hash: string; response: unknown; createdAt: Date };

export interface Tables {
  users: User; user_sessions: Session; families: Family; family_members: Member; family_invitations: Invitation; spaces: Space; ledgers: Ledger; accounts: Account; categories: Category;
  transactions: Transaction; transfers: Transfer; savings_pots: Pot; savings_movements: Movement; expected_money: Expected; plan_items: PlanItem; plan_payments: PlanPayment;
  commitments: Commitment; commitment_payments: CommitmentPayment; audit_logs: Audit; idempotency_keys: SavedRequest;
}

const ALL = { 'finance.view': 1, 'transactions.create': 1, 'transactions.reverse': 1, 'accounts.manage': 1, 'withdrawals.approve': 1, 'reports.view': 1, 'budgets.manage': 1, 'commitments.manage': 1, 'members.manage': 1, 'family.manage': 1 } as const;
export type Permission = keyof typeof ALL;
export const PERMISSIONS = Object.keys(ALL) as [Permission, ...Permission[]];
export const ROLES = {
  'Family Admin': PERMISSIONS,
  'Family Member': ['finance.view', 'transactions.create', 'reports.view'],
  Viewer: ['finance.view', 'reports.view'],
} satisfies Record<string, Permission[]>;
export type RoleName = keyof typeof ROLES;
export const ROLE_NAMES = Object.keys(ROLES) as [RoleName, ...RoleName[]];

// ----- Rules the database itself enforces, whatever the server code does -----
const text = { bsonType: 'string' }, decimal = { bsonType: 'decimal' }, orNull = (t: string) => ({ bsonType: [t, 'null'] });
const more = { bsonType: 'decimal', minimum: 0, exclusiveMinimum: true };
const shape = (properties: Record<string, object>, spaced = true) => {
  const all: Record<string, object> = spaced ? { spaceId: text, ...properties } : properties;
  return { $jsonSchema: { bsonType: 'object', required: Object.keys(all), properties: all } };
};
const unique = (key: Record<string, 1>, partial?: object): IndexDescription => ({ key, unique: true, ...(partial && { partialFilterExpression: partial }) });

export const SCHEMA: Record<keyof Tables, { validator?: object; indexes?: IndexDescription[] }> = {
  users: { validator: shape({ email: text, passwordHash: text }, false), indexes: [unique({ email: 1 })] },
  user_sessions: { indexes: [unique({ tokenHash: 1 }), { key: { chain: 1 } }, { key: { expiresAt: 1 }, expireAfterSeconds: 0 }] },
  families: {},
  family_members: { validator: shape({ familyId: text, userId: orNull('string'), role: { enum: ROLE_NAMES }, status: { enum: ['active', 'left'] } }, false), indexes: [unique({ familyId: 1, userId: 1 }, { userId: { $type: 'string' } }), { key: { userId: 1 } }] },
  family_invitations: { indexes: [unique({ codeHash: 1 })] },
  spaces: {
    // a space belongs to a family or to one person, never both and never neither
    validator: { $or: [{ kind: 'family', familyId: { $type: 'string' }, ownerUserId: null }, { kind: 'personal', ownerUserId: { $type: 'string' }, familyId: null }] },
    indexes: [unique({ familyId: 1 }, { familyId: { $type: 'string' } }), unique({ ownerUserId: 1 }, { ownerUserId: { $type: 'string' } })],
  },
  ledgers: { validator: shape({ balance: decimal, class: { enum: ['asset', 'liability', 'equity', 'income', 'expense'] } }), indexes: [{ key: { spaceId: 1 } }] },
  accounts: { validator: shape({ name: text, type: text, status: { enum: ['active', 'closed'] } }), indexes: [{ key: { spaceId: 1 } }] },
  categories: { validator: shape({ name: text, kind: { enum: ['income', 'expense'] } }), indexes: [{ key: { spaceId: 1, name: 1 } }] },
  transactions: {
    validator: {
      $and: [
        shape({ number: { bsonType: ['int', 'long', 'double'] }, amount: more, on: { bsonType: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, createdBy: text, entries: { bsonType: 'array', minItems: 2, items: { bsonType: 'object', required: ['ledgerId', 'amount'], properties: { ledgerId: text, amount: decimal } } } }),
        { $expr: { $eq: [{ $sum: '$entries.amount' }, 0] } }, // money in always equals money out
      ],
    },
    indexes: [unique({ spaceId: 1, number: 1 }), { key: { spaceId: 1, on: 1 } }, { key: { spaceId: 1, 'entries.ledgerId': 1, number: -1 } }, unique({ reversesId: 1 }, { reversesId: { $type: 'string' } })],
  },
  transfers: { validator: { $and: [shape({ fromSpaceId: text, toSpaceId: text, amount: more }, false), { $expr: { $ne: ['$fromSpaceId', '$toSpaceId'] } }] }, indexes: [{ key: { toSpaceId: 1, status: 1 } }, { key: { fromSpaceId: 1 } }] },
  savings_pots: { validator: shape({ name: text }), indexes: [{ key: { spaceId: 1 } }] },
  savings_movements: { validator: { $and: [shape({ potId: text, amount: decimal }), { $or: [{ kind: { $ne: 'withdrawal' } }, { amount: { $lt: 0 }, reason: { $type: 'string' } }] }] }, indexes: [{ key: { spaceId: 1, potId: 1, createdAt: -1 } }] },
  expected_money: { validator: shape({ amount: more }), indexes: [{ key: { spaceId: 1 } }] },
  plan_items: { validator: shape({ name: text, amount: { bsonType: 'decimal', minimum: 0 } }), indexes: [{ key: { spaceId: 1, sort: 1 } }] },
  plan_payments: {
    validator: { $and: [shape({ planItemId: text, month: { bsonType: 'string', pattern: '^\\d{4}-\\d{2}$' }, amount: more, planned: decimal }), { $or: [{ imported: true }, { transactionId: { $type: 'string' } }, { movementId: { $type: 'string' } }] }] },
    indexes: [{ key: { spaceId: 1, month: 1, planItemId: 1 } }, { key: { transactionId: 1 } }],
  },
  commitments: { validator: shape({ name: text, monthly: more }), indexes: [{ key: { spaceId: 1 } }] },
  commitment_payments: { validator: shape({ commitmentId: text, amount: more }), indexes: [{ key: { spaceId: 1, commitmentId: 1 } }, { key: { transactionId: 1 } }] },
  audit_logs: { validator: shape({ actorUserId: text, action: text }), indexes: [{ key: { spaceId: 1, at: -1 } }] },
  idempotency_keys: { indexes: [{ key: { createdAt: 1 }, expireAfterSeconds: 90 * 86_400 }] },
};
