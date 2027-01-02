#!/usr/bin/env node
// tekjobs CLI: init a profile folder, import a resume, check onboarding, scan, serve, mcp.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TASK_NAME, windowsSchedule } from './scraper/schedule.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const opt = (f) => { const i = rest.indexOf(f); return i >= 0 ? rest[i + 1] : undefined; };
const HELP = `tekjobs — a local job-search machine

  tekjobs init [dir] [--resume <file>]   create the profile folder (default ~/.tekjobs/profile), remember it, import a resume
  tekjobs init --sample [dir]            a complete, fictional search to look at first (default ~/.tekjobs/sample);
                                         nothing in it is real; \`tekjobs init\` afterwards starts your own
  tekjobs resume <file>                  import or replace the resume (PDF, DOCX, Markdown, text)
  tekjobs resume sync [<url|file>]       refresh Profile/Resume.md from where you keep your resume (a link-shared
                                         Google Doc, a public page, or a file); remembers the source; flags drafts
                                         that quote claims you removed (--dry to preview)
  tekjobs status                         what the onboarding still needs
  tekjobs --version                      the installed version
  tekjobs scan [--dry] [--criteria <name|file>]
                                         fetch every board, score, write matches; --criteria scores this one run
                                         with a named preset from Targets/Criteria/ instead of Search Criteria.md
  tekjobs mail [--days N]                read the mailbox for application updates (confirmations, rejections,
                                         interviews) through the local CLI's Gmail connector, read tools only;
                                         matches them to notes; you confirm each one on the Today page
  tekjobs add <url> [<url>...]           add postings you found yourself (LinkedIn, a newsletter, a friend);
                                         each link is read once, scored, and written as a note unless one exists
  tekjobs rescore --from <old.json>      apply changed scoring weights to notes that already exist (--dry to preview)
  tekjobs rescore --stamp-only           record the current weights on every note without changing a score
  tekjobs rescore --full [--dry]         score every note again from the note itself under the current criteria
                                         (for location, description or seniority rule changes); notes already
                                         at these weights are left alone
  tekjobs schedule [--time HH:MM] [--print]
                                         run the scan, then the read-only mail and calendar passes, every morning: creates the Windows task
                                         (07:30 by default), or prints the crontab or launchd line for macOS and
                                         Linux; --print shows the command without installing anything
  tekjobs import linkedin <zip|folder>   your LinkedIn data export into the search: who you know at each
                                         company, and the recruiters who wrote
                                         [--since YYYY-MM-DD] [--everyone] [--no-people] [--preview] [--dry]
                                         [--applications] your LinkedIn applications as notes at "applied", with the date
                                         [--saved] your saved jobs as notes at "reviewing"
  tekjobs up [--dev] [--port N]          start the API (and with --dev, Vite) detached: they stay up until \`down\`
  tekjobs down                           stop what \`up\` started
  tekjobs ps                             what \`up\` has running
  tekjobs board <slug> [--from ats] [--move]  where a failed board answers now; --move rewrites the watchlist row
  tekjobs calendar check [--days N]     read the Google Calendar, through the local CLI's connector with its read tools
                                         only, for interviews and calls about jobs on the board; confirm each in the app
  tekjobs journal [YYYY-MM-DD] [--write]  the day's journal from the record (runs, found, decisions, mail); --write
                                         puts it at the end of Logs/<date>.md, as every real scan does
  tekjobs serve                          the app + API on http://127.0.0.1:8787, in this terminal
  tekjobs mcp                            the MCP server on stdio (Claude Code, Codex, Cursor, Claude Desktop)

The profile folder is resolved from TEKJOBS_PROFILE, then ~/.tekjobs/config.json, then ~/.tekjobs/profile.
`;

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help') return console.log(HELP);
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') return console.log(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  if (cmd === 'schedule') return schedule();
  if (cmd === 'init' && rest.includes('--sample')) {
    // The fictional search, copied where the app and the MCP server will read it next. Its own folder by default,
    // so a later plain `init` starts the person's real profile beside it and leaves this one in place.
    const dirArg = rest.find((a) => !a.startsWith('--'));
    const dir = path.resolve(dirArg || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.tekjobs', 'sample'));
    const { installSample } = await import('./scraper/profile.mjs');
    const r = installSample(dir, { remember: true });
    console.log(`Sample profile: ${r.dir}  (${r.files} files)
  Jordan Example, a design engineer three weeks into a fictional search: fourteen postings, one interview, a rejection,
  people on the threads, two scan logs. Nothing in it is a real person, company or posting.

  tekjobs up           the app on http://127.0.0.1:8787 shows it (tekjobs down first if it is already running)
  tekjobs mcp          your AI client reads it too, until the next init
  tekjobs init         when you are ready for your own search; the sample folder stays where it is`);
    return;
  }
  if (cmd === 'init') {
    const dirArg = rest.find((a) => !a.startsWith('--') && a !== opt('--resume'));
    const dir = path.resolve(dirArg || process.env.TEKJOBS_PROFILE || path.join(process.env.USERPROFILE || process.env.HOME || '.', '.tekjobs', 'profile'));
    process.env.TEKJOBS_PROFILE = dir;
    const { initProfile, importResume, onboardingStatus } = await import('./scraper/profile.mjs');
    const r = initProfile(dir, { remember: true });
    console.log(`Profile folder: ${r.dir}${r.made.length ? `\n  created: ${r.made.join(', ')}` : '\n  (already existed; nothing overwritten)'}`);
    if (opt('--resume')) { const i = await importResume(path.resolve(opt('--resume')), dir); console.log(`Resume imported: ${i.chars} characters → ${i.source}`); }
    return printStatus(onboardingStatus(dir));
  }
  const { importResume, onboardingStatus } = await import('./scraper/profile.mjs');
  const { VAULT } = await import('./scraper/config.mjs');
  if (cmd === 'resume' && rest[0] === 'sync') {
    const { syncResume } = await import('./scraper/resume-sync.mjs');
    const source = rest.slice(1).find((a) => !a.startsWith('--')) || '';
    const r = await syncResume({ source, dry: rest.includes('--dry') });
    const show = (label, list, mark) => {
      if (!list.length) return;
      console.log(`\n${label} (${list.length}):`);
      for (const l of list.slice(0, 25)) console.log(`  ${mark} ${l.length > 110 ? l.slice(0, 107) + '...' : l}`);
      if (list.length > 25) console.log(`  ... and ${list.length - 25} more`);
    };
    console.log(`${r.wrote ? 'Synced' : 'Dry run, nothing written:'} ${r.kind} ${r.source} (${r.chars} characters) → ${r.note}`);
    console.log(r.previous ? `Compared with ${r.previous}.` : 'No earlier resume note to compare with.');
    if (r.previous && !r.removed.length && !r.added.length) console.log('No line changed.');
    show('Removed from the resume', r.removed, '-');
    show('Added to the resume', r.added, '+');
    if (r.stale.length) {
      console.log(`\nApplication packets still quoting claims the resume no longer makes (${r.stale.length}):`);
      for (const s of r.stale) console.log(`  ${s.note}\n    ${s.quotes.map((q) => `"${q}"`).join(', ')}`);
      console.log('Review those drafts before sending anything.');
    } else if (r.removed.length) console.log('\nNo application packet quotes a removed claim.');
    return;
  }
  if (cmd === 'resume') {
    const file = rest[0]; if (!file) return console.error('usage: tekjobs resume <file>  |  tekjobs resume sync [<url|file>] [--dry]');
    const i = await importResume(path.resolve(file)); console.log(`Resume imported: ${i.chars} characters → ${i.source}`);
    return printStatus(onboardingStatus(VAULT));
  }
  if (cmd === 'status') return printStatus(onboardingStatus(VAULT));
  if (cmd === 'scan') return run(process.execPath, [path.join(ROOT, 'run.mjs'), ...rest]);
  if (cmd === 'mail') {
    const mail = await import('./app/server/mail-check.mjs');
    const days = opt('--days') ? Number(opt('--days')) : undefined;
    mail.start({ sinceDays: days });
    process.stdout.write('Reading the mailbox through the local CLI (Gmail read tools only)');
    while (mail.items().running) { await new Promise((r) => setTimeout(r, 3000)); process.stdout.write('.'); }
    const s = mail.items(); console.log('');
    if (s.error) { console.error(s.error); process.exitCode = 1; return; }
    const pending = s.items.filter((i) => i.state === 'pending');
    console.log(`${s.items.length} application emails on file, ${pending.length} waiting for a decision. Confirm them on the Today page.`);
    for (const i of pending.slice(0, 40)) console.log(`  ${i.date}  ${i.kind.padEnd(12)} ${i.company} — ${i.role || '(role not stated)'}  → ${i.match === 'none' ? 'no note: would create one' : `${i.match} match, ${i.noteStatus}: ${i.suggestion.action}${i.suggestion.status ? ' ' + i.suggestion.status : ''}`}`);
    return;
  }
  if (cmd === 'add') {
    const urls = rest.filter((a) => !a.startsWith('--'));
    if (!urls.length) return console.error('usage: tekjobs add <url> [<url>...] [--dry]');
    const { importLink } = await import('./scraper/import-link.mjs');
    for (const u of urls) {
      const r = await importLink(u, { dry: rest.includes('--dry') });
      if (!r.ok) { console.log(`  x ${u}\n    ${r.error}`); continue; }
      const head = `${String(r.score).padStart(4)}  ${r.job.company} — ${r.job.title}  [${r.job.location || 'location n/a'}]`;
      if (r.added) console.log(`  + ${head}\n    ${r.note}${r.belowMin ? '\n    (below the scan\'s minimum score; written anyway because you asked for it)' : ''}`);
      else if (r.dry) console.log(`  · ${head}\n    would write ${r.note}`);
      else console.log(`  = ${head}\n    already here: ${r.reason}\n    ${r.existing}`);
    }
    return;
  }
  if (cmd === 'rescore') {
    const { rescore, rescoreFull } = await import('./scraper/rescore.mjs');
    const dry = rest.includes('--dry');
    if (rest.includes('--full')) {
      const r = rescoreFull({ dry });
      const bar = (await import('./scraper/config.mjs')).loadCriteria().minScore || 0;
      const crossed = r.changes.filter((c) => (c.stored >= bar) !== (c.updated >= bar));
      console.log(`${r.changed} of ${r.considered} notes ${dry ? 'would change' : 'updated'} under weights ${r.fingerprint}; ${r.alreadyCurrent} already carried them.`);
      console.log(`${crossed.filter((c) => c.updated >= bar).length} rise above the bar (${bar}), ${crossed.filter((c) => c.updated < bar).length} fall below it.`);
      for (const c of r.changes.slice(0, 15)) console.log(`  ${String(c.stored).padStart(4)} -> ${String(c.updated).padStart(4)}  ${c.company} — ${c.title.trim().slice(0, 50)}${c.status && c.status !== 'new' ? `  [${c.status}]` : ''}`);
      if (dry) console.log('\nNothing written. Run without --dry to apply.');
      return;
    }
    if (rest.includes('--stamp-only')) {
      const r = rescore({ dry, stampOnly: true });
      console.log(`${r.changed} of ${r.total} notes ${dry ? 'would be' : ''} stamped with weights ${r.fingerprint}.`);
      return;
    }
    const fromIdx = rest.indexOf('--from');
    const fromPath = fromIdx >= 0 ? rest[fromIdx + 1] : null;
    if (!fromPath) {
      console.error([
        'rescore needs the criteria your notes were scored under:',
        '  tekjobs rescore --from <old-criteria.json> [--dry]',
        '',
        'A note records its score but not the weights behind it, so without the old ones this would double-apply.',
      ].join('\n'));
      process.exitCode = 1;
      return;
    }
    const before = JSON.parse(fs.readFileSync(fromPath, 'utf8'));
    const r = rescore({ dry, before });
    console.log(`${r.changed} of ${r.total} notes ${dry ? 'would change' : 'updated'}.`);
    for (const c of r.changes.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 10)) {
      console.log(`  ${String(c.stored).padStart(4)} -> ${String(c.updated).padStart(4)} (${c.delta > 0 ? '+' : ''}${c.delta})  ${c.company} — ${c.title.trim().slice(0, 44)}`);
    }
    if (dry) console.log('\nNothing written. Run without --dry to apply.');
    return;
  }
  if (cmd === 'import' && rest[0] === 'linkedin') {
    const source = rest.slice(1).find((x) => !x.startsWith('--'));
    if (!source) return console.error('Usage: tekjobs import linkedin <path to the export zip or unpacked folder> [--since YYYY-MM-DD] [--everyone] [--no-people] [--preview] [--dry]\nRequest the larger archive at https://www.linkedin.com/mypreferences/d/download-my-data');
    const li = await import('./app/server/linkedin-import.mjs');
    const o = { since: opt('--since') || undefined, everyone: rest.includes('--everyone'), writePeople: !rest.includes('--no-people'), dry: rest.includes('--dry') };
    const jobsOpt = { since: o.since, applications: rest.includes('--applications'), saved: rest.includes('--saved'), dry: o.dry };
    if (rest.includes('--preview')) {
      const p = li.preview(source, o);
      if (jobsOpt.applications || jobsOpt.saved) p.jobs = li.importJobs(source, { ...jobsOpt, dry: true });
      return console.log(JSON.stringify(p, null, 2));
    }
    const s = li.runImport(source, o);
    const jobs = jobsOpt.applications || jobsOpt.saved ? li.importJobs(source, jobsOpt) : null;
    console.log(`LinkedIn export read from ${s.source}${s.dry ? ' (dry run, nothing written)' : ''}`);
    console.log(`  ${s.counts.connections} connections indexed, ${s.counts.threads} conversations and ${s.counts.invitations} invitations since ${s.since}, ${s.counts.applications} applications, ${s.counts.savedJobs} saved jobs`);
    console.log(`  People: ${s.people.created} created, ${s.people.recognised} already there, ${s.people.attached} put on job notes, ${s.people.logged} log lines; ${s.people.skipped} senders skipped (not recruiters or hiring managers; --everyone includes them)`);
    if (jobs) {
      if (jobsOpt.applications) console.log(`  Applications: ${jobs.applications.matched} already had a note (${jobs.applications.marked} moved to applied), ${jobs.applications.created} notes created at applied, ${jobs.applications.skipped} before ${jobs.since} or without a company`);
      if (jobsOpt.saved) console.log(`  Saved jobs: ${jobs.saved.matched} already had a note, ${jobs.saved.created} notes created at reviewing, ${jobs.saved.skipped} before ${jobs.since} or without a company`);
    }
    if (!s.dry) console.log(`  Index: ${s.indexPath}. Job notes now show who you know at each company.`);
    return;
  }
  if (cmd === 'calendar') {
    const cc = await import('./app/server/calendar-check.mjs');
    if (rest[0] === 'check') {
      const s = cc.start({ days: Number(opt('--days')) || undefined });
      console.log(`Reading the calendar through ${s.runner}, ${s.days} days ahead, read tools only. This takes a minute or two.`);
      while (cc.items().running) await new Promise((r) => setTimeout(r, 3000));
      const r = cc.items();
      if (r.error) return console.error(`Calendar check failed (${r.errorKind}): ${r.error}`);
      console.log(`${r.pending.length} event${r.pending.length === 1 ? '' : 's'} waiting for a decision in the app's Calendar page.`);
      for (const i of r.pending) console.log(`  ${i.start}  ${(i.timing?.label || '').padEnd(12)} ${i.kind.padEnd(14)} ${i.company} — ${i.summary || i.gist}${i.noteId ? `  → ${i.noteTitle} (${i.noteStatus})` : '  → no note'}`);
      return;
    }
    const r = cc.items();
    console.log(`${r.pending.length} pending calendar event${r.pending.length === 1 ? '' : 's'}; last read ${r.lastRun || 'never'}. Run: tekjobs calendar check`);
    return;
  }
  if (cmd === 'journal') {
    const { buildJournal, renderJournal, writeJournal } = await import('./scraper/journal.mjs');
    const date = rest.find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
    if (rest.includes('--write')) { const r = writeJournal(date); console.log(r.markdown); console.log(`Written to ${r.file}`); return; }
    console.log(renderJournal(buildJournal(date)));
    return;
  }
  if (cmd === 'board') {
    const slug = rest.find((x) => !x.startsWith('--') && x !== opt('--from'));
    if (!slug) return console.error('Usage: tekjobs board <slug> [--from <ats that failed>] [--move]');
    const { probeBoard, moveCompany } = await import('./scraper/find-board.mjs');
    const r = await probeBoard(slug, { except: opt('--from') || '' });
    console.log(r.note);
    if (rest.includes('--move') && r.found[0]) { const m = moveCompany({ slug, from: opt('--from') || '', to: r.found[0].ats }); console.log(m.moved ? `Moved ${m.row.name} to ${m.row.ats}; the next scan reads it there.` : `${m.row.name} already reads from ${m.row.ats}.`); }
    return;
  }
  if (cmd === 'up') return up();
  if (cmd === 'down') return down();
  if (cmd === 'ps') return ps();
  if (cmd === 'serve') return run(process.execPath, [path.join(ROOT, 'app', 'server', 'index.mjs')]);
  if (cmd === 'mcp') return run(process.execPath, [path.join(ROOT, 'app', 'server', 'mcp.mjs')]);
  console.error(`unknown command "${cmd}"\n`); console.log(HELP); process.exit(1);
}
function printStatus(s) {
  console.log(`\nOnboarding for ${s.dir}:`);
  console.log('  Search');
  for (const st of s.steps) console.log(`  ${st.done ? '✓' : '·'} ${st.label}${st.done ? '' : `   → ${st.how}`}`);
  console.log('  Application writing');
  for (const st of s.writing || []) console.log(`  ${st.done ? '✓' : '·'} ${st.label}${st.done ? '' : `   → ${st.how}`}`);
  const search = s.complete ? 'Search ready: the daily scan takes it from here.' : 'Search: not yet; the first unchecked line above is next.';
  const writing = s.writingReady ? 'Writing ready: drafts read the resume of record, Positioning and Voice.' : 'Writing: not yet; drafts fall back to the imported resume text until the notes above exist.';
  console.log(`\n${search}\n${writing}`);
}
function run(bin, args) { const p = spawn(bin, args, { stdio: 'inherit', env: process.env }); p.on('close', (c) => process.exit(c ?? 0)); }

// ---- up / down / ps: the servers, started once, detached from this terminal, left running until `down` ----
// A server started in a terminal dies with the tab, and one started by an editor's preview dies with the session;
// both meant starting them again every morning. These start the API (and with --dev, Vite) as detached processes
// with their output in ~/.tekjobs/run/*.log and their pids in servers.json, and nothing stops them but `down`.
const RUN_DIR = path.join(os.homedir(), '.tekjobs', 'run');
const RUN_FILE = path.join(RUN_DIR, 'servers.json');
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readRun = () => { try { return JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')); } catch { return {}; } };
const writeRun = (o) => { fs.mkdirSync(RUN_DIR, { recursive: true }); fs.writeFileSync(RUN_FILE, JSON.stringify(o, null, 2)); };
function startDetached(name, bin, args, env, cwd) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const log = path.join(RUN_DIR, `${name}.log`);
  const fd = fs.openSync(log, 'a');
  fs.writeSync(fd, `\n===== ${new Date().toISOString()} start =====\n`);
  const p = spawn(bin, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  p.unref();
  return { pid: p.pid, log, started: new Date().toISOString() };
}
function killTree(pid) {
  if (process.platform === 'win32') { spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' }); return; }
  try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
}
async function up() {
  const port = Number(opt('--port') || process.env.PORT || 8787);
  const vitePort = Number(opt('--vite-port') || 5173);
  const dev = rest.includes('--dev');
  const state = readRun();
  const next = { ...state };
  if (state.api && alive(state.api.pid)) console.log(`API already up: pid ${state.api.pid}, http://127.0.0.1:${state.api.port}`);
  else {
    next.api = { ...startDetached('api', process.execPath, [path.join(ROOT, 'app', 'server', 'index.mjs')], { PORT: String(port) }, ROOT), port };
    console.log(`API up: pid ${next.api.pid}, http://127.0.0.1:${port}  (log: ${next.api.log})`);
  }
  if (dev) {
    if (state.vite && alive(state.vite.pid)) console.log(`Vite already up: pid ${state.vite.pid}, http://localhost:${state.vite.port}`);
    else {
      const viteArgs = ['run', 'dev', '--', '--port', String(vitePort), '--strictPort'];
      const [bin, args] = process.platform === 'win32' ? ['cmd', ['/c', 'npm', ...viteArgs]] : ['npm', viteArgs];
      next.vite = { ...startDetached('vite', bin, args, {}, path.join(ROOT, 'app')), port: vitePort };
      console.log(`Vite up: pid ${next.vite.pid}, http://localhost:${vitePort}  (log: ${next.vite.log})`);
    }
  } else if (state.vite && !alive(state.vite.pid)) delete next.vite;
  writeRun(next);
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/summary`)).ok) break; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 250)); }
  console.log('They stay up until `tekjobs down`; closing this terminal does not stop them. `tekjobs ps` shows them.');
}
function down() {
  const state = readRun();
  let n = 0;
  for (const [name, s] of Object.entries(state)) {
    if (s?.pid && alive(s.pid)) { killTree(s.pid); n++; console.log(`${name} stopped (pid ${s.pid})`); }
  }
  try { fs.unlinkSync(RUN_FILE); } catch { /* nothing recorded */ }
  if (!n) console.log('Nothing was up.');
}
function ps() {
  const rows = Object.entries(readRun());
  if (!rows.length) return console.log('Nothing up. `tekjobs up` starts the API; `tekjobs up --dev` the API and Vite.');
  for (const [name, s] of rows) console.log(`${name.padEnd(5)} ${alive(s.pid) ? 'up  ' : 'gone'}  pid ${String(s.pid).padEnd(6)} http://127.0.0.1:${s.port}  since ${s.started}  log: ${s.log}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });

/**
 * The morning task. On Windows, a Task Scheduler entry that runs run.cmd (the scan, then the mail read) daily;
 * elsewhere, the crontab line or launchd plist that runs run.sh, printed for the person to install, because
 * editing a crontab unasked is not this tool's place. --print shows the Windows command without running it.
 */
function schedule() {
  // A task that runs from npx's cache breaks the first time the cache is cleaned. Install first.
  if (/[\\/]_npx[\\/]/.test(ROOT)) return console.error(`This copy of tekjobs runs from npx's cache, which does not last. Install it, then schedule from there:\n  npm install -g @timurtekb/tekjobs\n  tekjobs schedule`);
  const time = opt('--time') || '07:30';
  if (!/^\d{2}:\d{2}$/.test(time)) return console.error('--time wants HH:MM, for example 07:30');
  const [hh, mm] = time.split(':').map(Number);
  const printOnly = rest.includes('--print');
  if (process.platform === 'win32') {
    const { create, catchUp } = windowsSchedule({ time, script: path.join(ROOT, 'run.cmd') });
    console.log(`Windows Task Scheduler entry "${TASK_NAME}", daily at ${time}, running run.cmd (the scan, then the read-only mail and calendar passes), then set to catch up when the computer was asleep or off:\n  ${create}\n  ${catchUp}`);
    if (printOnly) return;
    const r = spawnSync(create, { shell: true, encoding: 'utf8' });
    if (r.status !== 0) return console.error(`schtasks answered ${r.status}: ${(r.stderr || r.stdout || '').trim()}\nRun the commands above in an elevated terminal if Windows asked for permission.`);
    console.log(`Installed. See it in Task Scheduler, or remove it with: schtasks /Delete /TN "${TASK_NAME}" /F`);
    const c = spawnSync(catchUp, { shell: true, encoding: 'utf8' });
    if (c.status === 0) console.log(`If the computer is asleep or off at ${time}, the scan runs once it is back.`);
    else console.error(`The task is installed, but it will skip a morning the computer sleeps through: turning on catch-up failed.\n${(c.stderr || c.stdout || '').trim()}\nIn Task Scheduler, open the task's Settings and tick "Run task as soon as possible after a scheduled start is missed".`);
    return;
  }
  const sh = path.join(ROOT, 'run.sh');
  console.log(`Add one line to your crontab (crontab -e), daily at ${time}:\n  ${mm} ${hh} * * * ${sh}\ncron skips a morning the computer sleeps through.\n`);
  if (process.platform === 'darwin') {
    const plist = path.join(process.env.HOME || '~', 'Library', 'LaunchAgents', 'com.tekjobs.scan.plist');
    console.log(`Or, on macOS, a launchd agent, which runs on waking when the computer slept through the time:
  cat > ${plist} <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.tekjobs.scan</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${sh}</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hh}</integer><key>Minute</key><integer>${mm}</integer></dict>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
</dict></plist>
EOF
  launchctl load ${plist}`);
  }
  console.log('\nBoth run run.sh: the scan, then the read-only mail and calendar passes, appending to data/runs.log.');
}
