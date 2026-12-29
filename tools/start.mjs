// Starts the FamilyFlow server and Expo together. Press Ctrl+C to stop both.
import { spawn, spawnSync } from 'node:child_process';
const npm = (args) => spawn('npm', args, { stdio: ['inherit', 'inherit', 'inherit'], shell: process.platform === 'win32' });
const server = npm(['run', 'start', '-w', '@familyflow/api']);
const stop = (code = 0) => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); // also ends the processes npm started
  else server.kill();
  process.exit(code);
};
server.on('exit', (code) => { console.error('The FamilyFlow server stopped.'); process.exit(code ?? 1); });
for (let i = 0; ; i++) {
  if (await fetch('http://localhost:3000/api/v1/health').then((r) => r.ok, () => false)) break;
  if (i > 120) { console.error('The server did not start.'); stop(1); }
  await new Promise((r) => setTimeout(r, 500));
}
const app = npm(['run', 'start', '-w', '@familyflow/mobile', '--', ...process.argv.slice(2)]);
app.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop());
