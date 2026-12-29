import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const production = process.env.NODE_ENV === 'production';
const dataDir = resolve(process.env.DATA_DIR ?? '.data');

/** In production the secret must come from the environment. On a developer's machine one is created once and kept out of git. */
function jwtSecret(): Uint8Array {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    return new TextEncoder().encode(fromEnv);
  }
  if (production) throw new Error('JWT_SECRET is required in production');
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'jwt-secret');
  if (!existsSync(file)) writeFileSync(file, randomBytes(48).toString('base64url'), { mode: 0o600 });
  return new TextEncoder().encode(readFileSync(file, 'utf8'));
}

export const config = {
  production,
  dataDir,
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: jwtSecret(),
  accessMinutes: 15,
  refreshDays: 30,
  /** The built web app. When it exists the server hands it out itself, so web and API share one address. */
  webDir: resolve(process.env.WEB_DIR ?? join(import.meta.dirname, '../../mobile/dist')),
  webOrigins: (process.env.WEB_ORIGINS ?? 'http://localhost:8081').split(','),
};
if (production && !config.databaseUrl) throw new Error('DATABASE_URL is required in production');
