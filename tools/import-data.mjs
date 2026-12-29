// Loads a FamilyFlow import file into your family. Usage: npm run import:data -- path/to/file.import.json
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
const base = `${process.env.API_URL ?? 'http://localhost:3000'}/api/v1`;
const path = process.argv[2];
if (!path) { console.error('Usage: npm run import:data -- path/to/file.import.json'); process.exit(1); }
const raw = readFileSync(path, 'utf8');
const ask = createInterface({ input: process.stdin, output: process.stdout });
const email = process.env.FF_EMAIL ?? (await ask.question('FamilyFlow email: '));
const password = process.env.FF_PASSWORD ?? (await ask.question('FamilyFlow password (shown as you type): '));
ask.close();
async function call(method, url, body, token) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', 'idempotency-key': createHash('sha256').update(raw).digest('hex'), ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) { console.error(data.message, data.fields ?? ''); process.exit(1); }
  return data;
}
const { accessToken } = await call('POST', '/auth/login', { email, password });
const me = await call('GET', '/me', undefined, accessToken);
const family = me.families[0];
if (!family) { console.error('Create your family in the app first, then run this again.'); process.exit(1); }
console.log(`Importing into ${family.name}...`);
console.log('Done:', await call('POST', `/spaces/${family.spaceId}/import`, JSON.parse(raw), accessToken));
