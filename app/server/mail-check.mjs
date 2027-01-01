// The response loop: what the mailbox says about the applications, reconciled with the notes.
//
// The same local CLI that writes the letters reads the mail, through the Gmail connector the person has
// already attached to it. The run is boxed: only the three Gmail read tools are allowed and every write tool
// (send, reply, draft, label, trash, forward) plus Bash/Write/Edit are denied by name, so a run can read and
// nothing else, whatever the model decides. The model's job is extraction into a fixed JSON shape; matching
// those entries to notes, and everything that changes a note, is deterministic code here, and nothing changes
// until a person confirms an item. Applied, interviewing and offer stay human statuses; so does rejected,
// because a wrong "rejected" is the one a person would mind most.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, loadCriteria } from '../../scraper/config.mjs';
import { writeJobNote } from '../../scraper/vault.mjs';
import { scoreJob } from '../../scraper/score.mjs';
import { htmlToText } from '../../scraper/sources.mjs';
import * as store from './store.mjs';
import * as people from './people.mjs';
import { runLLM, runnerConfig } from './cover-letter.mjs';

const FILE = path.join(DATA_DIR, 'mail-check.json');
const READ_TOOLS = ['mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__get_thread', 'mcp__claude_ai_Gmail__get_message'];
const DENY_TOOLS = ['send_message', 'reply', 'forward', 'create_draft', 'update_draft', 'send_draft', 'delete_draft', 'trash_message', 'trash_thread', 'untrash_message', 'untrash_thread', 'label_message', 'label_thread', 'unlabel_message', 'unlabel_thread', 'update_message_labels', 'create_label', 'update_label', 'delete_label', 'mark_message_spam', 'mark_thread_spam', 'unmark_message_spam', 'unmark_thread_spam', 'apply_sensitive_message_label', 'apply_sensitive_thread_label']
  .map((t) => `mcp__claude_ai_Gmail__${t}`).concat(['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch']);
export const KINDS = ['confirmation', 'rejection', 'advance', 'scheduling', 'info-request', 'outreach', 'other'];
const SEARCHES = [
  'from:(greenhouse.io OR greenhouse-mail.io OR ashbyhq.com OR lever.co OR hire.lever.co OR myworkdayjobs.com OR workday.com OR smartrecruiters.com OR jobvite.com OR icims.com)',
  'from:(workablemail.com OR workable.com OR rippling.com OR ats.rippling.com OR gem.com OR appreview.gem.com OR bamboohr.com OR breezy.hr OR teamtailor.com OR personio.de OR personio.com OR eightfold.ai OR successfactors.com OR taleo.net OR oraclecloud.com OR hirevue.com OR goodtime.io OR modernloop.io)',
  'subject:("your application" OR "thank you for applying" OR "thanks for applying" OR "application received" OR "application update" OR "application status" OR "regarding your application" OR "we received your application" OR "update from" OR "thank you for your interest" OR "your candidacy" OR "next steps" OR "next step" OR "not moving forward" OR "moving forward" OR interview OR "phone screen" OR "take-home" OR assessment OR offer)',
  // Recruiters and hiring managers writing about a role: LinkedIn's InMail relays, and the subjects they use.
  'from:(inmail-hit-reply@linkedin.com OR hit-reply@linkedin.com) OR subject:("reaching out" OR "opportunity" OR "role at" OR "position at" OR "contract position" OR "your background" OR "are you open")',
];
/** One more search per run: the companies the person has applied to, by name, so "Update from <company>" is found whatever sender it came from. */
const companySearch = (companies) => companies.length ? `(${companies.slice(0, 40).map((c) => `"${String(c).replace(/"/g, '')}"`).join(' OR ')})` : '';
const gmailLink = (id) => `https://mail.google.com/mail/u/0/#all/${id}`;

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { lastRun: null, sinceDays: null, items: [] }; } }
function persist(d) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(d, null, 2)); }

/** The extraction prompt. The companies list is a hint for recognition, not a filter: mail about others is still reported. */
export function prompt({ sinceDays = 21, companies = [] } = {}) {
  return `You are checking a job seeker's mailbox for updates about job applications. Use ONLY the Gmail search and read tools. Do not send, reply, draft, label, forward, trash or modify anything.

Run these searches, each with newer_than:${sinceDays}d appended, then stop:
${[...SEARCHES, companySearch(companies)].filter(Boolean).map((s, i) => `${i + 1}. ${s} newer_than:${sinceDays}d`).join('\n')}

Search results already carry subject, sender, date and a snippet. Decide from those. Read a thread when the sender is a LinkedIn relay and the person's name is not in the search result, when a confirmation or rejection names no role or the person has several applications at that company (to find the posting link or the requisition id), and otherwise only when the subject and snippet do not say whether the message is a confirmation of receipt, a rejection, or an advance (an interview, a screen, a scheduling request). Do not read threads that are plainly confirmations.

Report every message that is about one of the person's job applications: confirmations of receipt, rejections, invitations to interview or to schedule, requests to complete or add to an application. Also report a recruiter or hiring manager writing to the person about a specific role at a named company (kind "outreach"; company is the hiring company, not the agency; role is the role they name; fromName is the human's name even when the address is a LinkedIn relay). Ignore mass job alerts, newsletters, "I want to connect" notes that name no role, and anything not tied to an application or to a specific role.${companies.length ? `

The person's own records show applications at these companies (others may exist): ${companies.join(', ')}.` : ''}

Output ONLY a JSON array, no prose, no code fence, one object per message:
{"company": "company name as the email gives it", "role": "role title if stated, else empty string", "kind": "confirmation|rejection|advance|scheduling|info-request|outreach|other", "date": "YYYY-MM-DD", "gist": "one plain sentence", "from": "the sender exactly as the header shows it, Display Name <address>", "fromName": "the human who wrote, from the sender display name or the signature; empty only when no human is named. For a LinkedIn relay address (inmail-hit-reply@linkedin.com, hit-reply@linkedin.com) the display name is the person, so read the message if the search result does not show it; required for outreach", "postingUrl": "a link in the email to the job posting or to the application itself, if there is one, else empty string; never a scheduling, meeting, calendar or unsubscribe link", "when": "for an interview or scheduling email that names a date and time, that moment as YYYY-MM-DD HH:MM in the person's own time zone (date alone if no time is given), else empty string", "reqId": "a requisition or job id the email quotes (R-12345, JR100001, Job ID 10000001), else empty string", "messageId": "gmail message id", "subject": "subject line"}

If nothing matches, output [].`;
}

/** The model's text into clean entries, or an error that says what came back. */
export function parseOutput(text) {
  const s = String(text || '');
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error(`The runner returned no JSON array. It said: ${s.slice(0, 200).replace(/\s+/g, ' ')}`);
  let arr; try { arr = JSON.parse(s.slice(a, b + 1)); } catch (e) { throw new Error(`The runner's JSON did not parse: ${e.message}`); }
  if (!Array.isArray(arr)) throw new Error('The runner returned JSON that is not an array.');
  return arr.filter((m) => m && typeof m === 'object' && m.company && m.messageId).map((m) => ({
    company: String(m.company).trim(), role: String(m.role || '').trim(), kind: KINDS.includes(m.kind) ? m.kind : 'other',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(m.date || '')) ? m.date : '', gist: String(m.gist || '').trim().slice(0, 300),
    postingUrl: /^https?:\/\//i.test(String(m.postingUrl || '').trim()) && !/calendly|meeting|schedul|zoom\.us|goodtime|modernloop|unsubscribe|list-manage/i.test(String(m.postingUrl)) ? String(m.postingUrl).trim().slice(0, 500) : '', reqId: String(m.reqId || '').trim().slice(0, 60),
    from: String(m.from || '').trim(), fromName: String(m.fromName || '').trim().slice(0, 80), messageId: String(m.messageId).trim(), subject: String(m.subject || '').trim().slice(0, 200),
    when: /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(String(m.when || '').trim()) ? String(m.when).trim() : '',
  }));
}

const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/\b(inc|llc|ltd|corp|co|the)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const APPLIED_ISH = new Set(['applying', 'ready', 'applied', 'interviewing', 'offer', 'rejected']);
const OPEN_ISH = new Set(['new', 'reviewing', 'applying', 'ready']);

/** What confirming an entry would do to its note. Pure, so it can be tested. */
export function suggestionFor(kind, noteStatus, date) {
  // Outreach is a lead, not an application: a new note starts at reviewing, and an existing one just records it.
  if (kind === 'outreach') return noteStatus ? { action: 'record' } : { action: 'create', status: 'reviewing' };
  if (!noteStatus) return { action: 'create', status: kind === 'rejection' ? 'rejected' : kind === 'advance' || kind === 'scheduling' ? 'interviewing' : 'applied', appliedOn: date };
  if (kind === 'confirmation') return OPEN_ISH.has(noteStatus) ? { action: 'status', status: 'applied', appliedOn: date } : { action: 'record', appliedOn: date };
  if (kind === 'rejection') return noteStatus === 'rejected' ? { action: 'record' } : { action: 'status', status: 'rejected' };
  if (kind === 'advance' || kind === 'scheduling') return ['interviewing', 'offer'].includes(noteStatus) ? { action: 'record' } : { action: 'status', status: 'interviewing' };
  return { action: 'record' };
}

/**
 * Match mail entries to notes: same company by name, the exact role when the title matches, otherwise the
 * note that is furthest along, with the other candidates listed so a person can pick. Pure.
 */
const cleanUrl = (u) => String(u || '').toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '');
/** The posting's own id inside a URL: a long number (Greenhouse, Lever ids) or a UUID (Ashby). */
const postingIdOf = (u) => { const c = cleanUrl(u); const m = c.match(/\/(\d{6,})(?:\/|$)/) || c.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/); return m ? m[1] : ''; };
/** The note an email points at by its posting link or requisition id, when it carries one. Beats any title guess. */
export function linkMatch(m, notes) {
  const url = cleanUrl(m.postingUrl), pid = postingIdOf(m.postingUrl), req = String(m.reqId || '').trim().toLowerCase();
  if (!url && !req) return null;
  return notes.find((n) => {
    const nu = cleanUrl(n.url), nj = String(n.jobId || '').toLowerCase();
    if (url && nu && (nu === url || (pid && (nu.includes(pid) || nj.includes(pid))))) return true;
    if (req && req.length >= 4 && (nj.endsWith(':' + req) || nu.includes(req) || String(n.title || '').toLowerCase().includes(req))) return true;
    return false;
  }) || null;
}

export function reconcile(mails, notes) {
  const byCompany = new Map();
  for (const n of notes) { const k = norm(n.company); if (!k) continue; if (!byCompany.has(k)) byCompany.set(k, []); byCompany.get(k).push(n); }
  const rank = (n) => (APPLIED_ISH.has(n.status) ? 2 : n.status === 'reviewing' ? 1 : 0);
  return mails.map((m) => {
    const key = norm(m.company);
    let cands = byCompany.get(key) || [];
    if (!cands.length && key) cands = [...byCompany.entries()].filter(([k]) => k.startsWith(key + ' ') || key.startsWith(k + ' ')).flatMap(([, v]) => v);
    const linked = linkMatch(m, notes);
    const exact = linked || (m.role ? cands.find((n) => norm(n.title) === norm(m.role)) : null);
    const byRank = [...cands].sort((a, b) => rank(b) - rank(a) || (b.score || 0) - (a.score || 0));
    // An email that names a role the vault does not have is a different application, not the note that
    // happens to share the company: default to a new note and offer the company's notes as a pick. (Learned
    // on the first real run, when a Staff Product Designer confirmation landed on an Engineering Manager note.)
    const otherRole = !exact && m.role && cands.length > 0;
    const via = linked ? 'link' : exact ? 'title' : '';
    const best = exact || (otherRole ? null : byRank[0] || null);
    const match = exact ? 'exact' : otherRole ? 'company-other-role' : best ? 'company' : 'none';
    return {
      id: m.messageId, ...m, match, via, link: gmailLink(m.messageId),
      noteId: best ? best.id : '', noteTitle: best ? best.title : '', noteStatus: best ? best.status : '',
      candidates: byRank.slice(0, 6).map((n) => ({ id: n.id, title: n.title, status: n.status })),
      suggestion: suggestionFor(m.kind, best ? best.status : '', m.date),
      // The human who wrote, if one did; confirming puts them on the note and in People.
      person: people.fromMail(m),
      state: 'pending',
    };
  });
}

// ---------------- grouping ----------------
// One application produces several emails (a confirmation, then scheduling mail, then a decision), and the
// mailbox holds each one. A person decides once per application, so pending items are grouped by company and
// role; the strongest kind speaks for the group and the rest are recorded with it when it is confirmed.
const STRENGTH = { rejection: 5, advance: 4, scheduling: 4, outreach: 3, 'info-request': 2, confirmation: 1, other: 0 };
export function groupItems(items) {
  const groups = new Map();
  for (const i of items.filter((x) => x.state === 'pending')) {
    const key = `${norm(i.company)}|${norm(i.role)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  return [...groups.values()].map((members) => {
    const sorted = [...members].sort((a, b) => (STRENGTH[b.kind] - STRENGTH[a.kind]) || (b.date || '').localeCompare(a.date || ''));
    const rep = sorted[0];
    return {
      id: rep.id, ids: sorted.map((m) => m.id), count: members.length,
      company: rep.company, role: rep.role || sorted.find((m) => m.role)?.role || '',
      kind: rep.kind, kinds: [...new Set(sorted.map((m) => m.kind))], date: sorted.map((m) => m.date).sort().pop() || '',
      first: sorted.map((m) => m.date).filter(Boolean).sort()[0] || '',
      gist: rep.gist, subject: rep.subject, from: rep.from, link: rep.link,
      person: rep.person || sorted.find((m) => m.person)?.person || null,
      match: rep.match, noteId: rep.noteId, noteTitle: rep.noteTitle, noteStatus: rep.noteStatus, candidates: rep.candidates, suggestion: rep.suggestion,
    };
  }).sort((a, b) => (STRENGTH[b.kind] - STRENGTH[a.kind]) || b.date.localeCompare(a.date));
}

// ---------------- running ----------------
const run = { running: false, startedAt: null, finishedAt: null, error: '', errorKind: '', sinceDays: null, lastOutput: '' };
export function items() {
  const d = load();
  // Items written before the link existed get it here; the id is the Gmail message id.
  const all = (d.items || []).map((i) => (i.link ? i : { ...i, link: gmailLink(i.id) }));
  return { ...run, runner: runnerConfig().command, lastRun: d.lastRun, lastSinceDays: d.sinceDays, items: all, groups: groupItems(all) };
}
export function start({ sinceDays } = {}) {
  if (run.running) return items();
  const d = load();
  // Default window: since the last check plus a day of overlap, or three weeks the first time.
  const days = Number(sinceDays) || (d.lastRun ? Math.max(2, Math.ceil((Date.now() - Date.parse(d.lastRun)) / 864e5) + 1) : 21);
  Object.assign(run, { running: true, startedAt: new Date().toISOString(), finishedAt: null, error: '', errorKind: '', sinceDays: days });
  const notes = store.listJobs();
  const companies = [...new Set(notes.filter((n) => APPLIED_ISH.has(n.status)).map((n) => n.company))].sort();
  runLLM(prompt({ sinceDays: days, companies }), { timeoutMs: 15 * 60 * 1000, extraArgs: ['--allowedTools', ...READ_TOOLS, '--disallowedTools', ...DENY_TOOLS] })
    .then((text) => {
      run.lastOutput = String(text).slice(0, 4000);   // what the model said, for when the list looks wrong
      const fresh = reconcile(parseOutput(text), store.listJobs());
      const cur = load();
      const known = new Map((cur.items || []).map((i) => [i.id, i]));
      // A message already confirmed or dismissed keeps that state; everything else is re-matched against today's notes.
      const merged = fresh.map((i) => { const k = known.get(i.id); return k && k.state !== 'pending' ? { ...k, ...i, state: k.state, resolved: k.resolved } : i; });
      for (const k of known.values()) if (!merged.some((i) => i.id === k.id)) merged.push(k);   // older windows stay
      merged.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      persist({ lastRun: new Date().toISOString(), sinceDays: days, items: merged });
      Object.assign(run, { running: false, finishedAt: new Date().toISOString() });
    })
    .catch((e) => Object.assign(run, { running: false, finishedAt: new Date().toISOString(), error: e.message, errorKind: e.kind || 'failed' }));
  return items();
}

// ---------------- confirming ----------------
const mailLine = (i) => `Mail, ${i.date || 'undated'} (${i.kind}): ${i.gist} [message](${gmailLink(i.messageId)})`;

function appliedOnEmpty(id) {
  try { return /^- \*\*Applied on:\*\*\s*$/m.test(fs.readFileSync(store.getJob(id).path, 'utf8')); } catch { return false; }
}
/** Empty or absent: an older note may not carry the field at all. */
function fieldEmpty(id, field) {
  try { return !new RegExp(`^- \\*\\*${field}:\\*\\*[ \\t]*\\S`, 'm').test(fs.readFileSync(store.getJob(id).path, 'utf8')); } catch { return false; }
}

/**
 * Do what the group's strongest email suggests, to the note the person chose (or the matched one), record
 * every email in the group on that note, and mark them all confirmed.
 */
export async function confirm(id, { noteId } = {}) {
  const d = load();
  const group = groupItems(d.items || []).find((g) => g.ids.includes(id));
  const item = (d.items || []).find((i) => i.id === (group ? group.id : id));
  if (!item) throw Object.assign(new Error(`No mail item ${id}`), { status: 404 });
  const members = (d.items || []).filter((i) => (group ? group.ids : [id]).includes(i.id));
  // The earliest confirmation in the group is the application date; the strongest email decides the status.
  const appliedOn = members.filter((m) => m.kind === 'confirmation' && m.date).map((m) => m.date).sort()[0] || item.date;
  let target = noteId || item.noteId;
  const s = target ? suggestionFor(item.kind, store.getJob(target).status, appliedOn) : suggestionFor(item.kind, '', appliedOn);
  if (!target && s.action === 'create' && item.postingUrl) {
    // The email links the posting: the note comes from the posting, scored and described, not from the email.
    try { const r = (await store.importLinks([item.postingUrl]))[0]; if (r?.ok && r.id) target = r.id; } catch { /* the stub below */ }
  }
  if (!target) {
    if (s.action !== 'create') throw Object.assign(new Error('This entry matched no note; pick one or create one.'), { status: 400 });
    const criteria = loadCriteria();
    const job = { id: `mail:${item.messageId}`, source: 'mail', company: item.company, title: item.role || 'Role not stated in the email', url: item.postingUrl || gmailLink(item.messageId), location: '', remote: false, posted: item.date || null, salary: '', department: '', employmentType: '',
      descriptionHtml: `<p>Created from an application email (${item.kind}, ${item.date || 'undated'}): ${item.gist}</p><p>Subject: ${item.subject}</p><p>From: ${item.from}</p>`, foundVia: 'created from an application email', addedBy: 'mail' };
    job.descriptionText = htmlToText(job.descriptionHtml);
    const file = writeJobNote(job, scoreJob(job, criteria), criteria);
    target = path.basename(file, '.md');
    store.cacheClear?.();
  }
  if (s.action === 'status' || s.action === 'create') store.setStatus(target, s.status, 'app');
  if (appliedOn && members.some((m) => m.kind === 'confirmation') && appliedOnEmpty(target)) store.saveApplicationDraft(target, { field: 'Applied on', value: appliedOn });
  // A scheduling email that names a time puts the interview on the calendar; the latest one named wins, and a date the person already wrote is kept.
  const when = members.filter((m) => (m.kind === 'advance' || m.kind === 'scheduling') && m.when).map((m) => m.when).sort().pop();
  if (when && fieldEmpty(target, 'Interview on')) store.saveApplicationDraft(target, { field: 'Interview on', value: when });
  // Oldest first, so the note's Notes read in the order the mail arrived.
  for (const m of [...members].sort((a, b) => (a.date || '').localeCompare(b.date || ''))) store.addNote(target, mailLine(m), 'app');
  // The humans who wrote go on the note's People and get the mail on their own Log; machines do not.
  const persons = [...new Set(members.map((m) => { try { return people.recordFromMail(target, m, gmailLink(m.messageId)); } catch { return null; } }).filter(Boolean))];
  const at = new Date().toISOString();
  for (const m of members) { m.state = 'confirmed'; m.noteId = target; m.resolved = { at, action: s.action, status: s.status || '', persons }; }
  persist(d);
  return items();
}
/**
 * The safe set in one go: confirmations whose note matched by exact title. Each one either records the mail on
 * a note already marked applied or marks a still-open note applied as of the mail's date. Rejections, interview
 * signals, company-only matches and creates are left for one-at-a-time, since those deserve a look.
 */
export function safeGroups() {
  return groupItems(load().items || []).filter((g) => g.kind === 'confirmation' && g.match === 'exact' && g.noteId);
}
export async function confirmSafe() {
  const done = [];
  for (const g of safeGroups()) { try { await confirm(g.id); done.push(g.id); } catch { /* the next group still gets its turn */ } }
  return { confirmed: done.length, ...items() };
}
export function dismiss(id) {
  const d = load();
  const group = groupItems(d.items || []).find((g) => g.ids.includes(id));
  const members = (d.items || []).filter((i) => (group ? group.ids : [id]).includes(i.id));
  if (!members.length) throw Object.assign(new Error(`No mail item ${id}`), { status: 404 });
  const at = new Date().toISOString();
  for (const m of members) { m.state = 'dismissed'; m.resolved = { at, action: 'dismissed' }; }
  persist(d);
  return items();
}
