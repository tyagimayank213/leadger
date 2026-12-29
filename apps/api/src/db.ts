import { PGlite } from '@electric-sql/pglite';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPGlite } from 'pglite-prisma-adapter';
import { config } from './config.js';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;

/**
 * Two ways in, on purpose:
 *  - asUser(): the normal road. Drops to the restricted ff_app role, so the database's own privacy rules apply.
 *  - system: owner access, bypasses privacy rules. Only for sign-in and for creating a family or accepting an invitation.
 */
@Injectable()
export class Db implements OnModuleInit, OnModuleDestroy {
  system!: PrismaClient;
  private embedded?: PGlite;

  async onModuleInit() {
    if (config.databaseUrl) {
      this.system = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
      return; // schema changes are applied by `prisma migrate deploy`
    }
    const dir = process.env.DATA_DIR === 'memory' ? undefined : join(config.dataDir, 'pg');
    if (dir) mkdirSync(dir, { recursive: true });
    this.embedded = await PGlite.create(dir ? { dataDir: dir } : {});
    await this.migrateEmbedded(this.embedded);
    this.system = new PrismaClient({ adapter: new PrismaPGlite(this.embedded) });
  }

  async onModuleDestroy() {
    await this.system?.$disconnect();
    if (this.embedded && !this.embedded.closed) await this.embedded.close();
  }

  private async migrateEmbedded(pg: PGlite) {
    await pg.exec('create table if not exists _applied_migrations (name text primary key, at timestamptz not null default now())');
    const done = new Set((await pg.query<{ name: string }>('select name from _applied_migrations')).rows.map((r) => r.name));
    const root = join(import.meta.dirname, '../prisma/migrations');
    for (const name of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
      if (done.has(name)) continue;
      const sql = readFileSync(join(root, name, 'migration.sql'), 'utf8');
      await pg.transaction(async (tx) => {
        await tx.exec(sql);
        await tx.query('insert into _applied_migrations (name) values ($1)', [name]);
      });
    }
  }

  asUser<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.system.$transaction(
      async (tx) => {
        await tx.$executeRaw`select set_config('app.user_id', ${userId}, true)`;
        await tx.$executeRawUnsafe('set local role ff_app');
        return work(tx);
      },
      { timeout: 30_000, maxWait: 15_000 },
    );
  }
}
