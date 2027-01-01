// Everything that has to pass before a push, run here rather than on GitHub: `npm run verify`, and the pre-push
// hook (.husky/pre-push) runs it on its own. root, app and site do not depend on each other and run side by side.
// docker waits for them: an image build beside them saturates the disk, and everything else on the machine stalls.
//
//   root    the unit, API, MCP and CLI tests
//   app     tokens, types, the real bundle, the design-system rules, then a browser run of that bundle
//   site    types, the design-system rules and the real build, then that build served the way Vercel serves it
//   docker  the container image and its smoke test; only when what goes into the image's setup changed, or --docker
//
// The app is bundled into a temporary folder, never app/dist: a TekJobs server running from this checkout is
// serving app/dist, and replacing it mid-push would break the pages people have open.
//
// What is checked is the working tree, so uncommitted edits count. Name parts to run only those (`npm run verify -- site`).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const started = Date.now();
const secs = (since) => `${((Date.now() - since) / 1000).toFixed(0)}s`;

// git runs a hook with GIT_DIR and friends set; a test that calls git in its own temp folder must not inherit them.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const git = (...a) => execFileSync('git', a, { cwd: ROOT, env: ENV, encoding: 'utf8' }).trim();

// As a hook, git lists what is being pushed on stdin. Deleting a branch pushes nothing, so there is nothing to check.
if (args.includes('--pre-push')) {
  const refs = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean);
  if (refs.length && refs.every((l) => /^0+$/.test(l.split(' ')[1] || ''))) process.exit(0);
}

/** Run a command, keep its output for when it fails, and throw with it. */
function run(command, { cwd = ROOT, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    let out = '';
    const child = spawn(command, { cwd, env: { ...ENV, ...env }, shell: true });
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(Object.assign(new Error(`${command} failed`), { out }))));
  });
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

const root = () => run('npm test');

async function app() {
  const cwd = path.join(ROOT, 'app');
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'tekjobs-dist-'));
  try {
    await run('npx zengin tokens', { cwd });
    await Promise.all([
      run('npx tsc -p tsconfig.json --noEmit', { cwd }),
      run('npx zengin check', { cwd }),
      run(`npx vite build --outDir "${dist}" --emptyOutDir`, { cwd }),
    ]);
    await run('npx playwright test', { cwd, env: { TEKJOBS_DIST: dist } });
  } finally { fs.rmSync(dist, { recursive: true, force: true }); }
}

// Pages that load the Firebase Admin SDK, and what they answer with nobody signed in. From 2026-10-07 to
// 2027-01-01 every one of them was a 500 in production while types, rules and the build all passed.
const SITE_ROUTES = { '/': 200, '/docs/getting-started': 200, '/post-a-job': 200, '/login': 200, '/account': 307, '/api/postings': 401 };

async function site() {
  const cwd = path.join(ROOT, 'site');
  await run('npx zengin tokens', { cwd });
  await Promise.all([run('npx tsc --noEmit -p .', { cwd }), run('npx zengin check', { cwd }), run('npx next build', { cwd })]);
  const port = await freePort();
  let out = '';
  // Vercel's runtime will not require() an ES module; Node 22 on a desk will, and hides the failure without this flag.
  // The emulator address is never dialled: it only says an Admin SDK is configured, with no real credentials here.
  const server = spawn(process.execPath, ['--no-experimental-require-module', 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd, env: { ...ENV, NODE_OPTIONS: '--no-experimental-require-module', FIRESTORE_EMULATOR_HOST: '127.0.0.1:1', FIREBASE_PROJECT_ID: 'demo-tekjobs' },
  });
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });
  const get = (p) => fetch(`http://127.0.0.1:${port}${p}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  try {
    for (let i = 0; ; i++) {
      try { await get('/'); break; } catch (e) { if (i > 60 || server.exitCode !== null) throw Object.assign(new Error('the built site did not start'), { out }); await new Promise((r) => setTimeout(r, 250)); }
    }
    const wrong = [];
    await Promise.all(Object.entries(SITE_ROUTES).map(async ([p, want]) => { const { status } = await get(p); if (status !== want) wrong.push(`${p} answered ${status}, expected ${want}`); }));
    if (wrong.length) throw Object.assign(new Error('the built site has broken pages'), { out: `${wrong.join('\n')}\n\n${out}` });
  } finally { server.kill(); }
}

async function docker() {
  const tag = `tekjobs:verify-${process.pid}`, name = `tekjobs-verify-${process.pid}`;
  const call = (url, headers, want) => `docker exec ${name} node -e "fetch('${url}',{headers:${headers}}).then(r=>{if(r.status!==${want})process.exit(1)}).catch(()=>process.exit(1))"`;
  const url = 'http://127.0.0.1:8787/api/summary';
  await run(`docker build -t ${tag} .`);
  try {
    await run(`docker run -d --name ${name} ${tag}`);
    await new Promise((r) => setTimeout(r, 5000));
    await run(`docker exec ${name} tekjobs init --sample /vault`);
    await run(call(url, '{}', 200));
    await run(call(url, "{'x-forwarded-for':'100.64.0.2'}", 403));   // forwarded, with no allowed Tailscale login
  } finally {
    await run(`docker rm -f ${name}`).catch(() => {});
    await run(`docker rmi ${tag}`).catch(() => {});
  }
}

const PARTS = { root, app, site, docker };

/** Whether this branch touches the container's setup. Unknown (no origin/main here) counts as yes. */
function dockerChanged() {
  try { return git('diff', '--name-only', 'origin/main', '--', 'Dockerfile', '.dockerignore', 'deploy', 'package-lock.json', 'app/package-lock.json') !== ''; }
  catch { return true; }
}

let names = Object.keys(PARTS).filter((n) => args.includes(n));
const notes = [];
if (!names.length) {
  names = ['root', 'app', 'site'];
  if (args.includes('--docker') || dockerChanged()) {
    try { execFileSync('docker', ['info'], { stdio: 'ignore', env: ENV, timeout: 10_000 }); names.push('docker'); }
    catch { notes.push('docker  NOT CHECKED: Docker is not running, and this branch changes what goes into the image'); }
  }
}

const missing = names.filter((n) => n !== 'docker' && !fs.existsSync(path.join(ROOT, n === 'root' ? '' : n, 'node_modules')));
if (missing.length) {
  console.error(`verify: dependencies are not installed for ${missing.join(', ')}. Run npm ci in ${missing.map((n) => (n === 'root' ? 'the root' : `${n}/`)).join(' and ')}.`);
  process.exit(1);
}

console.log(`verify: ${names.join(', ')}`);
const failures = [];
const check = async (name) => {
  const t = Date.now();
  try { await PARTS[name](); console.log(`  ok    ${name}  ${secs(t)}`); }
  catch (e) { failures.push({ name, e }); console.log(`  FAIL  ${name}  ${secs(t)}  ${e.message}`); }
};
await Promise.all(names.filter((n) => n !== 'docker').map(check));
if (names.includes('docker')) await check('docker');
for (const n of notes) console.log(`  ${n}`);
for (const { name, e } of failures) console.error(`\n===== ${name}: ${e.message}\n${String(e.out || e.stack).trim().split('\n').slice(-60).join('\n')}`);
console.log(failures.length ? `\nverify: ${failures.map((f) => f.name).join(', ')} failed after ${secs(started)}. Nothing was pushed.` : `verify: all passed in ${secs(started)}`);
process.exit(failures.length ? 1 : 0);
