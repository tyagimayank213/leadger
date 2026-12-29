// Fails if a screen exists that the sign-in guard does not list.
import { readFileSync, readdirSync } from 'node:fs';
const layout = readFileSync(new URL('./src/app/_layout.tsx', import.meta.url), 'utf8');
const missing = readdirSync(new URL('./src/app/', import.meta.url)).map((f) => f.replace(/\.tsx$/, '')).filter((f) => f !== '_layout' && !layout.includes(`'${f}'`) && !layout.includes(`"${f}"`));
if (missing.length) { console.error('Not listed in the sign-in guard:', missing.join(', ')); process.exit(1); }
