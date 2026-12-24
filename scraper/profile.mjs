// Profile folder lifecycle: create it, import a resume, report what is still missing, save the interview's output.
// Shared by the CLI (cli.mjs), the API server and the MCP server.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { P, VAULT, rememberProfileDir, loadCriteria, profileSettings, writeProfileSettings, localDay } from './config.mjs';
import { RESUME_NOTE, LEGACY_RESUME_NOTES } from './resume-sync.mjs';
import { extractText } from './resume.mjs';

const STARTER = fileURLToPath(new URL('./starter/', import.meta.url));
const SAMPLE = fileURLToPath(new URL('../samples/vault/', import.meta.url));
const today = () => localDay();

/**
 * Create the folder layout and starter notes in `dir` (default: the resolved profile dir). Never overwrites.
 * `remember` writes the machine pointer (~/.tekjobs/config.json): the CLI's `init` asks for it, because that is what
 * init means; the app and the MCP server never do, since a server reading a profile through TEKJOBS_PROFILE must
 * not redirect every other session on the machine to it.
 */
export function initProfile(dir = VAULT, { remember = false } = {}) {
  const made = [];
  const mk = (rel, content) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) return;
    fs.writeFileSync(file, content);
    made.push(rel);
  };
  for (const d of ['Profile', 'Targets', 'Jobs', 'Logs', '.tekjobs']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  mk('Profile/Profile.md', fs.readFileSync(path.join(STARTER, 'profile.md'), 'utf8').replace('{{date}}', today()));
  mk('Targets/Search Criteria.md', criteriaNote(fs.readFileSync(path.join(STARTER, 'criteria.json'), 'utf8').trim()));
  mk('Targets/Companies.md', companiesNote(fs.readFileSync(path.join(STARTER, 'companies-table.md'), 'utf8')));
  mk('README.md', readme(dir));
  if (remember) rememberProfileDir(dir);
  return { dir, made };
}

/**
 * Copy the fictional sample search (samples/vault, shipped in the package) into `dir` and make it the profile the
 * app and the MCP server read next. Refuses a folder that already has files in it: it never merges into a real one.
 */
export function installSample(dir, { remember = false } = {}) {
  if (!fs.existsSync(SAMPLE)) throw new Error(`The sample folder is missing from this install (${SAMPLE}).`);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} already has files in it. Pick an empty folder: tekjobs init --sample <dir>`);
  fs.cpSync(SAMPLE, dir, { recursive: true });
  fs.mkdirSync(path.join(dir, '.tekjobs'), { recursive: true });
  if (remember) rememberProfileDir(dir);
  const count = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(d, e.name)) : 1), 0);
  return { dir, files: count(dir) };
}

/** Copy a resume into Profile/ and write its extracted text beside it as `Resume - Source.md`. */
export async function importResume(file, dir = VAULT) {
  if (!fs.existsSync(file)) throw Object.assign(new Error(`No such file: ${file}`), { status: 404 });
  const text = await extractText(file);
  if (text.trim().length < 200) throw Object.assign(new Error(`The resume text came out at ${text.trim().length} characters; a resume is at least 200. If it is a scanned PDF, export it as text or DOCX first.`), { status: 422 });
  const profileDir = path.join(dir, 'Profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const dest = path.join(profileDir, `Resume - Original${path.extname(file).toLowerCase()}`);
  if (path.resolve(file) !== path.resolve(dest)) fs.copyFileSync(file, dest);
  const md = `---\ntype: resume-source\nimported: ${today()}\noriginal: ${JSON.stringify(path.basename(file))}\n---\n# Resume, as imported\n\n> Text extracted from the original by \`tekjobs resume\`. The interview reads this; the polished resume drafts live in their own notes.\n\n${text}\n`;
  fs.writeFileSync(path.join(profileDir, 'Resume - Source.md'), md);
  // The same import establishes the resume of record (Profile/Resume.md) when the profile has none, in the shape
  // `tekjobs resume sync` writes, and remembers the imported file as the source so a later sync re-reads it. A
  // record that already exists is left alone: replacing it is what `resume sync <file>` is for, and it says so.
  const recordRel = [RESUME_NOTE, ...LEGACY_RESUME_NOTES].find((rel) => fs.existsSync(path.join(dir, rel)));
  let record = recordRel || '';
  let recordCreated = false;
  if (!recordRel) {
    const note = ['---', 'type: resume', 'status: current', `source: ${JSON.stringify(dest)}`, 'source_kind: file', `synced: ${today()}`, '---',
      `> **Resume of record, created from the import on ${today()} by \`tekjobs resume\`.** Application drafts read this note and only claim what it says. To replace it, import again with \`tekjobs resume sync <file>\` or pick a file on the Profile page.`, '', text.trim(), ''].join('\n');
    fs.writeFileSync(path.join(dir, RESUME_NOTE), note);
    record = RESUME_NOTE; recordCreated = true;
  }
  if (path.resolve(dir) === VAULT && !profileSettings().resumeSource) writeProfileSettings({ resumeSource: dest });
  return { original: dest, source: path.join(profileDir, 'Resume - Source.md'), chars: text.length, record: path.join(dir, record), recordCreated };
}

/** What the onboarding still needs. Drives the CLI, the app's Onboarding screen and the MCP status tool. */
export function onboardingStatus(dir = VAULT) {
  const exists = (rel) => fs.existsSync(path.join(dir, rel));
  const read = (rel) => { try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { return ''; } };
  const profile = read('Profile/Profile.md');
  const profileFilled = !!profile && !/^status: draft$/m.test(profile) && !/\(The interview fills this in/.test(profile);
  let criteria = null; let criteriaFilled = false;
  try { criteria = loadCriteria(); criteriaFilled = Object.keys(criteria.titleTerms || {}).length > 0; } catch { /* absent or invalid */ }
  const jobs = exists('Jobs') ? fs.readdirSync(path.join(dir, 'Jobs')).filter((f) => f.endsWith('.md')).length : 0;
  // Two contracts. "Search ready" is the five steps the scan needs; "writing ready" is what the application drafts
  // need on top, so a person is never told the setup is complete and then shown a Profile page full of warnings.
  const steps = [
    { id: 'folder', label: 'Profile folder exists', done: exists('Targets/Search Criteria.md') && exists('Targets/Companies.md'), how: 'tekjobs init [dir]' },
    { id: 'resume', label: 'Resume imported', done: exists('Profile/Resume - Source.md') || (exists('Profile') && fs.readdirSync(path.join(dir, 'Profile')).some((f) => /^Resume.*\.md$/i.test(f))), how: 'tekjobs resume <file.pdf|docx|md>' },
    { id: 'profile', label: 'Profile written by the interview', done: profileFilled, how: 'Run the interview. Connect the server once (Claude Code: claude mcp add tekjobs -- tekjobs mcp; other clients: the command tekjobs mcp), then say: Use the tekjobs MCP server, call onboarding_status, then onboarding_materials, and follow its script.' },
    { id: 'criteria', label: 'Search criteria filled (title terms set)', done: criteriaFilled, how: 'The interview writes them; or edit Targets/Search Criteria.md.' },
    { id: 'scan', label: 'First scan has run', done: jobs > 0, how: 'tekjobs scan, or the Runs screen.' },
  ];
  const writing = [
    { id: 'record', label: 'Resume of record note (Profile/Resume.md)', done: [RESUME_NOTE, ...LEGACY_RESUME_NOTES].some(exists), how: 'tekjobs resume <file> creates it from the import; tekjobs resume sync <url|file> replaces it later.' },
    { id: 'positioning', label: 'Positioning note: which story leads, the evidence rule, what is never claimed', done: exists('Profile/Positioning.md'), how: 'The interview writes it (save_profile with note=positioning); or write Profile/Positioning.md yourself.' },
    { id: 'voice', label: 'Voice note: how you write, with one letter you would send', done: exists('Profile/Voice.md'), how: 'The interview writes it (save_profile with note=voice); or write Profile/Voice.md yourself.' },
  ];
  return { dir, steps, complete: steps.every((s) => s.done), writing, writingReady: writing.every((s) => s.done), jobs, profilePath: path.join(dir, 'Profile', 'Profile.md') };
}

/** Everything the interviewing LLM needs in one call: resume text, current notes, and the script to follow. */
export function onboardingMaterials(dir = VAULT) {
  const read = (rel) => { try { return fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { return ''; } };
  let criteriaRaw = '';
  const m = read('Targets/Search Criteria.md').match(/```json\s*\n([\s\S]*?)\n```/); if (m) criteriaRaw = m[1];
  return {
    status: onboardingStatus(dir),
    resumeText: read('Profile/Resume - Source.md').replace(/^---[\s\S]*?---\n/, ''),
    profile: read('Profile/Profile.md'),
    criteria: criteriaRaw,
    script: INTERVIEW_SCRIPT,
  };
}

const PROFILE_NOTES = {
  profile: { file: 'Profile.md', type: 'profile', min: 100 },
  positioning: { file: 'Positioning.md', type: 'positioning', min: 80 },
  voice: { file: 'Voice.md', type: 'voice', min: 60 },
};
/** Write one of the profile notes in full: Profile.md by default, or Positioning.md / Voice.md with `note`. The previous version is kept beside it. */
export function saveProfile(markdown, dir = VAULT, { note = 'profile' } = {}) {
  const spec = PROFILE_NOTES[note];
  if (!spec) throw Object.assign(new Error(`note must be one of ${Object.keys(PROFILE_NOTES).join(', ')}`), { status: 400 });
  if (!markdown || markdown.trim().length < spec.min) throw Object.assign(new Error(`${spec.file} is too short to save; write the full note.`), { status: 400 });
  let md = note === 'profile' ? markdown.replace(/^status: draft$/m, 'status: interviewed') : markdown;
  if (!/^---\n/.test(md)) md = `---\ntype: ${spec.type}\nupdated: ${today()}${note === 'profile' ? '\nstatus: interviewed' : ''}\n---\n${md}`;
  md = md.replace(/^updated: .*$/m, `updated: ${today()}`);
  const file = path.join(dir, 'Profile', spec.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, 'Profile', `${spec.file.replace(/\.md$/, '')}.before-${today()}.md`));
  fs.writeFileSync(file, md);
  return { saved: file, note };
}

/** Fetch a public page (portfolio, GitHub, LinkedIn export is a file, not a URL) as text for the interview to summarize. */
export async function fetchLink(url, { maxChars = 20000 } = {}) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http(s) URLs.'), { status: 400 });
  // A link that does not resolve should say so in words the interviewer can pass on, not "fetch failed".
  let res;
  try { res = await fetch(u, { headers: { 'user-agent': 'TekJobs/1.0 (onboarding; fetching a link the user gave)', accept: 'text/html,text/plain,application/json' }, signal: AbortSignal.timeout(20000), redirect: 'follow' }); }
  catch (e) { const why = e.name === 'TimeoutError' ? 'no answer in 20 seconds' : (e.cause && e.cause.code) || e.message; throw Object.assign(new Error(`Could not fetch ${u.hostname}: ${why}. Ask the person to check the link, or to paste the page's text instead.`), { status: 502 }); }
  const html = await res.text();
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  return { url, status: res.status, chars: text.length, text: text.slice(0, maxChars), truncated: text.length > maxChars };
}

const INTERVIEW_SCRIPT = `You are onboarding a job seeker into TekJobs. Goal: write Profile/Profile.md and the criteria JSON so the daily scan finds the right roles for THIS person. Be direct and specific; no filler.

1. Read resumeText. Extract: name, location, current role and dates, the last three roles, stack and tools, quantified outcomes (numbers, scale, team size), and the through-line of the career. If the resume is missing, ask the user to run \`tekjobs resume <file>\` or paste it.
2. Ask the user, in ONE message, only what the resume cannot tell you (skip anything already clear):
   - Target titles (2 to 6). Offer a guess from the resume and let them edit it.
   - Seniority they are applying at (senior / staff / lead / principal / manager).
   - Work mode: remote only, hybrid, on-site; and where they live.
   - Pay floor (base), and a stretch band under it they would still look at.
   - Must-have keywords (stack, domain) and hard exclusions (titles, industries, company types).
   - Company stage or size preference, if any.
   - Links: portfolio, GitHub, personal site. Fetch each with fetch_link and fold what you learn into the profile. LinkedIn: ask for their data-export ZIP contents or a pasted summary; never scrape a LinkedIn page.
   - Earliest start date.
   - How they write: two or three rules in their own words, and words they refuse to use. And anything that must never be claimed about them (a title they did not hold, work they did not do).
3. Write Profile/Profile.md using the existing note's headings (Basics · What you are, in three sentences · Target roles table with tiers A/B · Constraints & preferences · Proof points · Documents). Proof points are one line each, with numbers. Call save_profile with the full markdown.
3b. Write the two notes the application drafts read, from the same answers, and save each with save_profile: note=positioning for Profile/Positioning.md (headings: Which story leads · The evidence rule · What must never be claimed; the evidence rule is that every claim traces to a line of the resume), and note=voice for Profile/Voice.md (headings: Rules · A letter I would send; the letter is under 120 words, in their voice, using only facts from the resume). Show both to the user before saving and change what they object to.
4. Build the criteria from the current JSON (keep every key). Set:
   - titleTerms: exact lowercase substrings that appear in real job titles for the target roles, weighted 40 for exact-fit titles down to ~20 for adjacent ones. Include common variants ("front-end", "frontend", "front end").
   - titleExclude: add the user's hard exclusions as lowercase substrings (titles and words in titles; abbreviations like "sr." and "dir." are spelled out before matching).
   - companyExclude: industries, company types and names the user will not work for, as lowercase substrings of the company name ("casino", "gambling", "staffing", "defense"). Title words do not catch these.
   - descTerms: 15 to 30 stack/domain words with weights 2 to 6.
   - salary.minAnnual and salary.stretchAnnual as integers (or null if the user declines).
   - location.requireRemote true only if the user said remote only; add their metro to bayAreaTerms with bayAreaBoost 12 if hybrid there is acceptable.
   Call set_criteria with the full JSON string. It is validated before writing.
5. Call run_scan with dry=true and poll scan_status every few seconds until running is false (two to three minutes; the scan runs on its own, so if this session ends first, the next one can pick up with scan_status). If you cannot poll between turns, pass wait=240 to run_scan and it answers when the scan is done. A dry run writes no notes, so do not use search_jobs yet: call scan_preview limit=15 and show the user the top matches with score, pay band and one reason each. Ask whether the list looks right. Adjust the criteria once if it does not (set_criteria, then another dry run_scan and scan_preview). When it does, call run_scan with dry=false and poll scan_status until it finishes; that run writes the notes, and search_jobs and the app's Today page work from then on.
6. Call onboarding_status once more. Read its "learned" block back to the user as a short confirmation in their own terms: the roles and the title terms that find them (flag any role with no term), where, the floor and the stretch, what is excluded, the proof points letters will lean on, and what remains. Ask what is wrong and fix it with save_profile or set_criteria. Then say plainly which of the two contracts it reports, search ready and writing ready, tell them where things live (Profile/Profile.md, Positioning.md, Voice.md, Targets/Search Criteria.md, Jobs/), and remind them the daily scan runs on its own from here.`;

function criteriaNote(json) {
  return `---
type: config
updated: ${today()}
---
# Search Criteria

> **The scraper reads the JSON block below.** The onboarding interview fills it from your resume and your answers; after that, edit it here. Weights are additive points. A job needs \`minScore\` to get its own note in \`Jobs/\`.

How scoring works:
- **titleTerms** — best single match in the job title counts fully, each extra match adds 5. Empty until the interview runs.
- **titleExclude** — any hit in the title drops the job entirely. Abbreviations are spelled out first, so "director" catches "Sr. Dir".
- **companyExclude** — any hit in the company name drops the job entirely: industries, staffing agencies, names.
- **noTitleMatchPenalty** — a posting whose title matches nothing in \`titleTerms\` takes this hit, so location and recency alone can't carry it over the bar.
- **descTerms** — each term found in the description adds its weight (capped at \`descCap\`).
- **seniority** — senior/staff/lead/principal adds; junior/intern subtracts.
- **location** — remote adds; with \`requireRemote\` on, anything not remote takes \`notRemotePenalty\` and drops out. Clearly non-US-only listings subtract heavily.
- **salary** — a stated range at or above \`minAnnual\` adds; between \`stretchAnnual\` and \`minAnnual\` is the stretch band (small penalty, kept visible); below subtracts. No stated range is neutral.
- **recency** — posted within 7 days adds, over 90 days subtracts.
- **openSources** — aggregator feeds that need no company slug. Set one to \`false\` to drop it. \`wellfound\` and \`builtin\` read those sites' remote listing pages rather than an API, and are off until you turn them on: both sites' terms discourage automated reading, so the choice is yours. When on, each loses to the same job from its ATS when both turn up.
- **email** — job alert emails you save into the \`Inbox\` folder of this profile, as \`.eml\`. This is how the boards with no public API get in: LinkedIn, Indeed, Otta and Wellfound all send alerts, and an email in your own mailbox is your own data. Nothing contacts those sites — it reads files you put there, and the links are for you to open. Links to Greenhouse, Lever, Ashby and Workday are picked up from any sender. Rows are thin (a title, a company, usually a location), so they score below the same job from an ATS and lose to it when both turn up.
- **adzuna** — the one source that needs a key. Set \`ADZUNA_APP_ID\` and \`ADZUNA_APP_KEY\` in the environment (free at developer.adzuna.com), turn \`openSources.adzuna\` on, and it searches your top \`titleTerms\` in each country under \`adzuna.countries\`. It reaches listings that never appear on a company ATS board, but its descriptions come back as snippets, so those rows score lower than the same job fetched from its ATS.
- **usajobs** — every US federal posting. Set \`USAJOBS_API_KEY\` and \`USAJOBS_EMAIL\` (free at developer.usajobs.gov; the email is the one the key is registered to) and turn \`openSources.usajobs\` on. Unlike Adzuna it returns the whole description, so these rows score on equal footing, and it carries a real application deadline.
- **thejobsapi** lists jobs from employers in the US, Canada, the UK, Australia and Germany. Enable it in Criteria → Sources. Choose **Try with free sample jobs** to search literal title terms in the shared US sample, refreshed daily at midnight UTC. No key is sent. Choose **Connect your account** and set \`THEJOBSAPI_KEY\` for full search ([free 14-day trial](https://thejobsapi.com/sign-up), then a subscription). It searches your top \`titleTerms\` as title phrases in each country under \`thejobsapi.countries\` and returns the whole description with the employer's own link, so these rows score on equal footing. Every job returned counts against the plan: \`window\` keeps a run to recent postings and \`maxJobs\` caps it. It lists what is new rather than everything still open, so its notes are not marked closed by the scan.

\`\`\`json
${json}
\`\`\`
`;
}

function companiesNote(table) {
  return `---
type: config
updated: ${today()}
---
# Company Watchlist

> **The scraper reads the table below.** Add a row to start watching a company; delete a row to stop. \`ATS\` names the platform; \`Slug\` is the company's board token on that platform (for Greenhouse, Lever, Ashby: the part of the URL after \`boards.greenhouse.io/\`, \`jobs.lever.co/\`, or \`jobs.ashbyhq.com/\`). Tier is yours (A = dream, B = strong, C = fine). The scraper rewrites the \`Status\` column on every run: \`ok · N\` or \`bad-slug\`.

Platforms: \`greenhouse\`, \`lever\`, \`ashby\`, \`workday\` (slug \`host/tenant/site\`), \`rippling\`, \`smartrecruiters\`, \`workable\`, \`bamboohr\`, \`breezy\`, \`personio\`, \`teamtailor\`, \`eightfold\` (slug \`host/domain\`), and single-company fetchers \`atlassian\`, \`github\`, \`spotify\`, \`amazon\`, \`google\`, \`apple\` (slug \`-\`; Google and Apple are read from their career pages, keyword-searched, mostly on-site roles). Aggregators with no slug are toggled in [[Targets/Search Criteria]] under \`openSources\`.

This starter list is the community registry: tech companies whose boards answer without a login. Cut it to what you care about, or add your own.

${table}`;
}

function readme(dir) {
  return `# TekJobs profile folder

This folder is your job search: profile, resume, criteria, watchlist, one note per matched job, and logs. It is plain markdown. Open it in Obsidian or any editor; the TekJobs app and its MCP server read and write the same files.

- \`Profile/Profile.md\` — who you are and what you want (written by the onboarding interview)
- \`Profile/Resume - Source.md\` — your resume as text, as imported
- \`Profile/Resume.md\` — the resume of record: what every draft is allowed to claim (created by the import; \`tekjobs resume sync\` replaces it)
- \`Profile/Positioning.md\` and \`Profile/Voice.md\` — how the story is told and how you write; the interview writes them
- \`Targets/Search Criteria.md\` — how postings are scored (JSON block)
- \`Targets/Companies.md\` — which boards are watched
- \`Jobs/\` — one note per match; change \`status:\` to move it through the pipeline
- \`Logs/\` — what each scan found
- \`.tekjobs/\` — scan state (safe to delete; the next scan rebuilds it, existing notes are never overwritten)

Folder: ${dir}
`;
}
