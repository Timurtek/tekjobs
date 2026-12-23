// The Jobs API answers with the newest postings in a window, so a posting it returned yesterday and not today
// has not closed. This runs the real scan twice on a throwaway profile, with The Jobs API as its only source
// and fetch answered from a file (test/fixtures/thejobsapi/stub-fetch.mjs), and reads the notes it leaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB = pathToFileURL(path.join(ROOT, 'test', 'fixtures', 'thejobsapi', 'stub-fetch.mjs')).href;
const KEY = 'tja_test_0000000000000000';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tekjobs-thejobsapi-'));
const profile = path.join(home, 'profile');
const pagesFile = path.join(home, 'pages.json');
const logFile = path.join(home, 'requests.log');

const starter = JSON.parse(fs.readFileSync(path.join(ROOT, 'scraper', 'starter', 'criteria.json'), 'utf8'));
const criteria = {
  ...starter,
  minScore: 20,
  titleTerms: { 'design engineer': 40 },
  // Every other feed off, the ones that are on by default included, so the only request is the one under test.
  openSources: { ...Object.fromEntries(Object.keys(starter.openSources).map((k) => [k, false])), tekjobs: false, thejobsapi: true },
};
fs.mkdirSync(path.join(profile, 'Targets'), { recursive: true });
fs.writeFileSync(path.join(profile, 'Targets', 'Search Criteria.md'), `# Search Criteria\n\n\`\`\`json\n${JSON.stringify(criteria, null, 2)}\n\`\`\`\n`);
fs.writeFileSync(path.join(profile, 'Targets', 'Companies.md'), '| Company | ATS | Slug | Tier | Status | Notes |\n|---|---|---|---|---|---|\n');

const posting = (id, title, organization) => ({
  id, title, organization, url: `https://careers.${organization.toLowerCase().replace(/\W+/g, '')}.example/jobs/${id}`, apply_url: null,
  source: 'greenhouse', source_type: 'ats', board: 'example', status: 'active',
  posted_at: new Date(Date.now() - 864e5).toISOString(), first_seen_at: new Date().toISOString(),
  locations: [{ label: 'Remote, US', city: null, state: null, country: 'US' }], remote: true, work_arrangement: 'remote',
  employment_types: ['FULL_TIME'], salary: { min: 160000, max: 200000, currency: 'USD', period: 'YEAR', source: 'employer' },
  description_html: '<p>Own the component library. React, TypeScript, design systems.</p>',
});

function scan(pages) {
  fs.writeFileSync(pagesFile, JSON.stringify(pages));
  fs.rmSync(logFile, { force: true });
  const r = spawnSync(process.execPath, ['--import', STUB, path.join(ROOT, 'run.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, TEKJOBS_PROFILE: profile, THEJOBSAPI_KEY: KEY, THEJOBSAPI_STUB_PAGES: pagesFile, THEJOBSAPI_STUB_LOG: logFile },
  });
  assert.equal(r.status, 0, `the scan failed:\n${r.stdout}\n${r.stderr}`);
  const requests = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { out: r.stdout + r.stderr, requests };
}
const notes = () => Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(profile, '.tekjobs', 'seen.json'), 'utf8'))).map(([id, rec]) => [id, fs.readFileSync(rec.path, 'utf8')]));

test('a scan with The Jobs API on files a note per match, and a posting missing from the next answer stays open', () => {
  const first = scan([{ jobs: [posting(501, 'Senior Design Engineer', 'Northwind Labs')], next_cursor: null }]);
  assert.equal(first.requests.length, 1, 'one term, one page, one request, and nothing to any other host');
  assert.equal(first.requests[0].authorization, `Bearer ${KEY}`);
  assert.equal(new URL(first.requests[0].url).searchParams.get('title'), '"design engineer"');
  assert.ok(!first.out.includes(KEY), 'the key is not printed by a run');
  assert.match(first.out, /The Jobs API: 1 postings/);
  let byId = notes();
  assert.deepEqual(Object.keys(byId), ['tja:501']);
  assert.match(byId['tja:501'], /^listing: open$/m);
  assert.match(byId['tja:501'], /https:\/\/careers\.northwindlabs\.example\/jobs\/501/);
  assert.match(byId['tja:501'], /\$160k - \$200k/);
  assert.match(byId['tja:501'], /Own the component library/, 'the whole description is in the note');

  const second = scan([{ jobs: [posting(502, 'Design Engineer, Platform', 'Fjord Systems')], next_cursor: null }]);
  assert.match(second.out, /closed: 0/);
  byId = notes();
  assert.deepEqual(Object.keys(byId).sort(), ['tja:501', 'tja:502']);
  assert.match(byId['tja:501'], /^listing: open$/m, 'not in the newer answer is not closed');
  assert.match(byId['tja:502'], /^listing: open$/m);

  const third = scan([{ jobs: [], next_cursor: null }]);
  assert.match(third.out, /closed: 0/);
  assert.match(notes()['tja:501'], /^listing: open$/m, 'a window with nothing new closes nothing either');
  assert.ok(!fs.readdirSync(profile, { recursive: true }).some((f) => fs.statSync(path.join(profile, f)).isFile() && fs.readFileSync(path.join(profile, f), 'utf8').includes(KEY)), 'the key is written nowhere in the profile folder');
});
