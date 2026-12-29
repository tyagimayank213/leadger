import { ForbiddenException, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { Decimal128, MongoClient, MongoServerError, type ClientSession, type Collection, type Db as Database, type Document, type Filter, type FindOptions, type OptionalUnlessRequiredId, type UpdateFilter } from 'mongodb';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { PERMISSIONS, ROLES, SCHEMA, type Family, type Member, type Permission, type Space, type Tables, type Transfer } from './schema.js';

export type Num = Decimal.Value | Decimal128 | null | undefined;
export const D = (v: Num) => new Decimal(v instanceof Decimal128 ? v.toString() : (v ?? 0));
/** Exact amount in the form the database stores. */
export const dec = (v: Num) => Decimal128.fromString(D(v).toFixed());

type New<T> = Omit<T, '_id' | 'spaceId' | 'familyId'> & { _id?: string };

/** Records that can be read and added to, but never changed. Every query is limited to one space (or family) and callers cannot widen it. */
export class Log<T extends { _id: string }> {
  constructor(protected readonly rows: Collection<T>, protected readonly scope: Partial<T>, protected readonly session?: ClientSession) {}
  protected own(filter: Filter<T>) { return { $and: [filter, this.scope] } as unknown as Filter<T>; }

  all(filter: Filter<T> = {}, options: FindOptions = {}) { return this.rows.find(this.own(filter), { ...options, session: this.session }).toArray() as Promise<T[]>; }
  one(filter: Filter<T>) { return this.rows.findOne(this.own(filter), { session: this.session }) as Promise<T | null>; }
  async get(id: string, missing = 'Not found') {
    const row = await this.one({ _id: id } as Filter<T>);
    if (!row) throw new NotFoundException(missing);
    return row;
  }
  count(filter: Filter<T> = {}) { return this.rows.countDocuments(this.own(filter), { session: this.session }); }
  /** Stages may group and reshape. Stages that read other collections would step outside the space, so they are refused. */
  sum<R extends Document>(match: Filter<T>, stages: Document[]) {
    if (/"\$(lookup|graphLookup|unionWith|out|merge|facet)"/.test(JSON.stringify(stages))) throw new Error('This stage could leave the space');
    return this.rows.aggregate<R>([{ $match: this.own(match) }, ...stages], { session: this.session }).toArray();
  }
  async add(row: New<T>): Promise<T> { return (await this.addAll([row]))[0]!; }
  async addAll(rows: New<T>[]): Promise<T[]> {
    const full = rows.map((r) => ({ _id: randomUUID(), ...r, ...this.scope }) as unknown as T);
    if (full.length) await this.rows.insertMany(full as unknown as OptionalUnlessRequiredId<T>[], { session: this.session });
    return full;
  }
}
/** Records that may also be changed. */
export class Table<T extends { _id: string }> extends Log<T> {
  async set(filter: Filter<T>, values: Partial<T>) {
    const known = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Partial<T>;
    if (!Object.keys(known).length) return this.count(filter);
    return (await this.rows.updateMany(this.own(filter), { $set: known } as UpdateFilter<T>, { session: this.session })).matchedCount;
  }
  /** Reads a row and holds it until this work is saved, so two requests at once cannot both act on the old value. */
  async hold(id: string, missing = 'Not found') {
    const row = await this.rows.findOneAndUpdate(this.own({ _id: id } as Filter<T>), { $inc: { rev: 1 } } as unknown as UpdateFilter<T>, { session: this.session, returnDocument: 'after' });
    if (!row) throw new NotFoundException(missing);
    return row as unknown as T;
  }
}

const allowed = (member: Member) => {
  const codes = new Set<Permission>(ROLES[member.role]);
  for (const o of member.overrides) o.allowed ? codes.add(o.code as Permission) : codes.delete(o.code as Permission);
  return codes;
};

/** One space, opened for one person whose right to be there was already checked. The only way to reach financial records. */
export class Book {
  constructor(private readonly db: Db, readonly space: Space, readonly userId: string, readonly permissions: ReadonlySet<Permission>, private readonly session?: ClientSession) {}
  private table<K extends keyof Tables>(name: K) { return new Table<Tables[K]>(this.db.raw(name), { spaceId: this.space._id } as unknown as Partial<Tables[K]>, this.session); }
  private log<K extends keyof Tables>(name: K) { return new Log<Tables[K]>(this.db.raw(name), { spaceId: this.space._id } as unknown as Partial<Tables[K]>, this.session); }
  get accounts() { return this.table('accounts'); }
  get categories() { return this.table('categories'); }
  get pots() { return this.table('savings_pots'); }
  get expected() { return this.table('expected_money'); }
  get planItems() { return this.table('plan_items'); }
  get planPayments() { return this.table('plan_payments'); }
  get commitments() { return this.table('commitments'); }
  get commitmentPayments() { return this.table('commitment_payments'); }
  // Money history: no way to change a row exists here. Balances and reversal marks move only through settle() and markReversed().
  get ledgers() { return this.log('ledgers'); }
  get transactions() { return this.log('transactions'); }
  get movements() { return this.log('savings_movements'); }
  get auditLogs() { return this.log('audit_logs'); }

  require(code: Permission) { if (!this.permissions.has(code)) throw new ForbiddenException('You do not have permission to do this'); }
  audit(action: string, entity: string, entityId: string | null, after: unknown) { return this.auditLogs.add({ actorUserId: this.userId, action, entity, entityId, after, at: new Date() }); }

  /** Reserves the next transaction numbers. This also makes money movements in one space happen strictly one after another. */
  async nextNumbers(count: number) {
    const row = await this.db.raw('spaces').findOneAndUpdate({ _id: this.space._id }, { $inc: { lastNumber: count } }, { session: this.mustSave(), returnDocument: 'after' });
    return row!.lastNumber - count + 1;
  }
  async settle(changes: Map<string, Decimal>) {
    const result = await this.db.raw('ledgers').bulkWrite([...changes].map(([ledgerId, by]) => ({ updateOne: { filter: { _id: ledgerId, spaceId: this.space._id }, update: { $inc: { balance: dec(by) } } } })), { session: this.mustSave() });
    if (result.matchedCount !== changes.size) throw new Error('An entry points outside its space');
  }
  async markReversed(id: string, by: string) {
    const r = await this.db.raw('transactions').updateOne({ _id: id, spaceId: this.space._id, reversedById: null }, { $set: { reversedById: by } }, { session: this.mustSave() });
    return r.matchedCount === 1;
  }

  /** Where to send a member's money, without letting the family see anything in that person's space. */
  async personalSpaceOf(memberId: string) {
    const member = await this.db.raw('family_members').findOne({ _id: memberId, familyId: this.space.familyId!, status: 'active' }, { session: this.session });
    if (!member || !this.space.familyId) throw new NotFoundException('Member not found');
    const space = member.userId && (await this.db.raw('spaces').findOne({ ownerUserId: member.userId }, { session: this.session, projection: { _id: 1 } }));
    return { name: member.displayName, spaceId: space ? space._id : null };
  }
  send(transfer: Pick<Transfer, 'kind' | 'toSpaceId' | 'amount' | 'fromTransactionId'>) {
    return this.db.raw('transfers').insertOne({ _id: randomUUID(), ...transfer, fromSpaceId: this.space._id, toTransactionId: null, status: 'awaiting_recipient', createdAt: new Date() }, { session: this.mustSave() });
  }
  waiting() { return this.db.raw('transfers').find({ toSpaceId: this.space._id, status: 'awaiting_recipient' }, { session: this.session, sort: { createdAt: 1 } }).toArray(); }
  /** Succeeds once per transfer, and only for the person it was sent to. */
  claim(id: string, toTransactionId: string) {
    return this.db.raw('transfers').findOneAndUpdate({ _id: id, toSpaceId: this.space._id, status: 'awaiting_recipient' }, { $set: { status: 'complete', toTransactionId } }, { session: this.mustSave() });
  }
  private mustSave() { if (!this.session) throw new Error('Money can only move inside a database transaction'); return this.session; }
}

/** One family's people, opened for one of its active members. */
export class FamilyDesk {
  readonly members: Table<Member>;
  readonly invitations: Table<Tables['family_invitations']>;
  constructor(private readonly db: Db, readonly family: Family, readonly userId: string, readonly permissions: ReadonlySet<Permission>, private readonly session?: ClientSession) {
    this.members = new Table(db.raw('family_members'), { familyId: family._id }, session);
    this.invitations = new Table(db.raw('family_invitations'), { familyId: family._id }, session);
  }
  audit(action: string, entity: string, entityId: string | null, after: unknown) {
    return new Log(this.db.raw('audit_logs'), { spaceId: this.family.spaceId }, this.session).add({ actorUserId: this.userId, action, entity, entityId, after, at: new Date() });
  }
}

/**
 * MongoDB has no row-level security, so privacy is enforced here: financial records are reachable only through a Book,
 * which exists only after the person's access was checked. `raw` is for sign-in and for creating or joining a family.
 */
@Injectable()
export class Db implements OnModuleInit, OnModuleDestroy {
  private client!: MongoClient;
  private database!: Database;
  private local?: { stop(): Promise<unknown> };

  raw<K extends keyof Tables>(name: K) { return this.database.collection<Tables[K]>(name); }

  async onModuleInit() {
    const uri = config.mongoUri ?? (await this.startLocal());
    this.client = await new MongoClient(uri, { appName: 'FamilyFlow', maxPoolSize: 20, serverSelectionTimeoutMS: 15_000, ignoreUndefined: false }).connect();
    this.database = this.client.db(config.mongoDatabase);
    await this.prepare();
  }
  async onModuleDestroy() { await this.client?.close(); await this.local?.stop(); }
  async ping() { await this.database.command({ ping: 1 }); }

  /** On a developer's computer with no MONGODB_URI, runs a private MongoDB that keeps its files in .data */
  private async startLocal() {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const dbPath = join(config.dataDir, 'mongo');
    mkdirSync(dbPath, { recursive: true });
    const server = await MongoMemoryServer.create({ instance: { dbPath, port: 27117, ip: '127.0.0.1', replSet: 'local', storageEngine: 'wiredTiger' } });
    this.local = { stop: () => server.stop({ doCleanup: false }).catch(() => false) }; // Ctrl+C may already have stopped it
    const uri = 'mongodb://127.0.0.1:27117/?directConnection=true';
    const admin = await new MongoClient(uri).connect();
    try {
      await admin.db('admin').command({ replSetInitiate: { _id: 'local', members: [{ _id: 0, host: '127.0.0.1:27117' }] } }).catch((e: MongoServerError) => { if (e.codeName !== 'AlreadyInitialized') throw e; });
      for (let i = 0; !(await admin.db('admin').command({ hello: 1 })).isWritablePrimary; i++) {
        if (i > 150) throw new Error('The local database did not start');
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally { await admin.close(); }
    return uri;
  }

  /** Creates collections, rules and indexes. Skipped when nothing changed since the last start. */
  private async prepare() {
    const meta = this.database.collection<{ _id: string; version: string }>('familyflow_meta');
    const version = createHash('sha256').update(JSON.stringify(SCHEMA)).digest('hex');
    const current = await meta.findOne({ _id: 'schema' });
    if (current?.version === version) return;
    const names = Object.keys(SCHEMA) as (keyof Tables)[];
    const existing = new Set((await this.database.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    if (!current) { // never touch another app's data that happens to live in the same database
      for (const n of names) if (existing.has(n) && (await this.database.collection(n).findOne())) throw new Error(`The database "${this.database.databaseName}" already holds another app's "${n}". Use an empty database name.`);
      await meta.insertOne({ _id: 'schema', version: '' });
    }
    await Promise.all(names.map(async (n) => {
      const { validator = {}, indexes } = SCHEMA[n];
      if (existing.has(n)) await this.database.command({ collMod: n, validator, validationLevel: 'strict', validationAction: 'error' });
      else await this.database.createCollection(n, { validator }).catch((e: MongoServerError) => { if (e.codeName !== 'NamespaceExists') throw e; });
      if (indexes?.length) await this.database.collection(n).createIndexes(indexes);
    }));
    await meta.updateOne({ _id: 'schema' }, { $set: { version } });
  }

  /** All or nothing. If two pieces of work collide, MongoDB undoes one and it runs again. */
  transaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    return this.client.withSession((s) => s.withTransaction(() => work(s), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' }));
  }

  /** People outside a space get the same answer as for a space that does not exist. */
  private async open(userId: string, spaceId: string, session?: ClientSession) {
    const space = await this.raw('spaces').findOne({ _id: spaceId }, { session });
    if (space?.ownerUserId === userId) return new Book(this, space, userId, new Set(PERMISSIONS), session);
    const member = space?.familyId ? await this.raw('family_members').findOne({ familyId: space.familyId, userId, status: 'active' }, { session }) : null;
    const codes = member && allowed(member);
    if (!space || !codes?.has('finance.view')) throw new NotFoundException('Space not found');
    return new Book(this, space, userId, codes, session);
  }
  async read<T>(userId: string, spaceId: string, work: (book: Book) => Promise<T>) { return work(await this.open(userId, spaceId)); }
  /** With a key, the work is saved once however many times the same request arrives. The key is saved together with the money. */
  write<T>(userId: string, spaceId: string, code: Permission, work: (book: Book) => Promise<T>, once?: { key: string; input: unknown }): Promise<T> {
    return this.transaction(async (session) => {
      const _id = `${userId}:${once?.key}`;
      const hash = createHash('sha256').update(JSON.stringify([spaceId, once?.input])).digest('hex');
      const keys = this.raw('idempotency_keys');
      const book = await this.open(userId, spaceId, session);
      book.require(code);
      const before = once && (await keys.findOne({ _id }, { session }));
      if (before) {
        if (before.hash !== hash) throw new SameKeyError();
        return before.response as T;
      }
      const result = JSON.parse(JSON.stringify(await work(book))) as T;
      if (once) {
        try { await keys.insertOne({ _id, hash, response: result, createdAt: new Date() }, { session }); }
        catch (e) {
          if (e instanceof MongoServerError && e.code === 11000) e.addErrorLabel('TransientTransactionError'); // the twin request won: run again and return its answer
          throw e;
        }
      }
      return result;
    });
  }

  private async desk(userId: string, familyId: string, session?: ClientSession) {
    const member = await this.raw('family_members').findOne({ familyId, userId, status: 'active' }, { session });
    const family = member && (await this.raw('families').findOne({ _id: familyId }, { session }));
    if (!family) throw new NotFoundException('Family not found');
    return new FamilyDesk(this, family, userId, allowed(member), session);
  }
  async readFamily<T>(userId: string, familyId: string, work: (desk: FamilyDesk) => Promise<T>) { return work(await this.desk(userId, familyId)); }
  changeFamily<T>(userId: string, familyId: string, code: Permission, work: (desk: FamilyDesk) => Promise<T>): Promise<T> {
    return this.transaction(async (session) => {
      const desk = await this.desk(userId, familyId, session);
      if (!desk.permissions.has(code)) throw new ForbiddenException('You do not have permission to do this');
      await this.raw('families').updateOne({ _id: familyId }, { $inc: { rev: 1 } }, { session }); // one change at a time, so two admins cannot remove each other
      return work(desk);
    });
  }
  permissionsOf(member: Member) { return allowed(member); }
}
export class SameKeyError extends Error {}
