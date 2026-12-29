import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const envFile = resolve(import.meta.dirname, '../.env'); // a developer's own settings, never in git
if (existsSync(envFile)) process.loadEnvFile(envFile);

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
  mongoUri: process.env.MONGODB_URI || undefined,
  /** Leave empty to use the database named in the address. */
  mongoDatabase: process.env.MONGODB_DATABASE || undefined,
  jwtSecret: jwtSecret(),
  accessMinutes: 15,
  refreshDays: 30,
  /** The built web app. When it exists the server hands it out itself, so web and API share one address. */
  webDir: resolve(process.env.WEB_DIR ?? join(import.meta.dirname, '../../mobile/dist')),
  webOrigins: (process.env.WEB_ORIGINS ?? 'http://localhost:8081').split(','),
};
if (production && !config.mongoUri) throw new Error('MONGODB_URI is required in production');
