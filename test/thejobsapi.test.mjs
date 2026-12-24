// The Jobs API is the one source that bills per job returned, so what the adapter asks for matters as much as
// what it reads. Nothing here touches the network: fetch is replaced by a script of answers, the postings are
// invented, and every request the adapter makes is kept so the tests can count them.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fetchTheJobsAPI, OPEN_SOURCES } from '../scraper/sources-extra.mjs';
import { parseSalary } from '../scraper/score.mjs';
import { record, healthState } from '../scraper/health.mjs';

const KEY = 'tja_test_0000000000000000';
const realFetch = globalThis.fetch;
const realKey = process.env.THEJOBSAPI_KEY;
let calls = [];
let answers = [];

const page = (jobs, next_cursor = null) => ({ status: 200, body: { jobs, next_cursor } });
const problem = (status, extra = {}, headers = {}) => ({ status, headers, body: { type: `https://httpproblems.com/http-status/${status}`, title: 'Problem', status, instance: '/v1/jobs', ...extra } });
const posting = (id, over = {}) => ({
  id, title: 'Senior Design Engineer', organization: 'Northwind Labs', url: `https://careers.northwind.example/jobs/${id}`, apply_url: null,
  source: 'greenhouse', source_type: 'ats', board: 'northwind', status: 'active',
  posted_at: '2026-12-20T15:00:00.000Z', first_seen_at: '2026-12-20T16:10:00.000Z', updated_at: '2026-12-20T16:10:00.000Z', expired_at: null, valid_through: null,
  locations: [{ label: 'Austin, TX', city: 'Austin', state: 'TX', country: 'US', postal_code: null, latitude: 30.27, longitude: -97.74, precision: 'city' }],
  remote: false, work_arrangement: 'hybrid', employment_types: ['FULL_TIME'],
  salary: { min: 150000, max: 190000, currency: 'USD', period: 'YEAR', source: 'employer' },
  description_html: '<p>Build the design system with React and TypeScript.</p>',
  ...over,
});
const criteria = (thejobsapi = {}, rest = {}) => ({ titleTerms: { 'design engineer': 40, 'ux engineer': 30 }, thejobsapi, ...rest });
const params = (i) => new URL(calls[i].url).searchParams;

beforeEach(() => {
  calls = []; answers = [];
  process.env.THEJOBSAPI_KEY = KEY;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    const a = answers.shift();
    if (!a) throw new Error(`unexpected request: ${url}`);
    if (a.throws) throw a.throws;
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json', ...(a.headers || {}) } });
  };
});
after(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.THEJOBSAPI_KEY; else process.env.THEJOBSAPI_KEY = realKey;
});

test('it is an opt-in feed: registered, off in the starter criteria, and silent without a key', async () => {
  assert.equal(OPEN_SOURCES.thejobsapi.fn, fetchTheJobsAPI);
  assert.ok(!OPEN_SOURCES.thejobsapi.defaultOn, 'a paid source is never on by default');
  const starter = JSON.parse(fs.readFileSync(new URL('../scraper/starter/criteria.json', import.meta.url), 'utf8'));
  assert.equal(starter.openSources.thejobsapi, false);
  assert.deepEqual({ ...starter.thejobsapi, _note: undefined }, { _note: undefined, countries: ['US'], queries: [], maxQueries: 6, window: '7d', maxJobs: 200 }, 'the starter block states the defaults the adapter uses');
  delete process.env.THEJOBSAPI_KEY;
  const r = await fetchTheJobsAPI(criteria());
  assert.equal(r.ok, false);
  assert.match(r.error, /needs THEJOBSAPI_KEY/);
  assert.equal(calls.length, 0, 'no key, no request');
});

test('a search is a title phrase per profile term, newest first, within the window, with the key in a header only', async () => {
  answers = [page([posting(1)]), page([])];
  const r = await fetchTheJobsAPI(criteria());
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2, 'one request per term when the first page is the last');
  assert.equal(new URL(calls[0].url).origin + new URL(calls[0].url).pathname, 'https://api.thejobsapi.com/v1/jobs');
  assert.equal(params(0).get('title'), '"design engineer"', 'the heaviest term first, as a phrase');
  assert.equal(params(1).get('title'), '"ux engineer"');
  assert.equal(params(0).get('country'), 'US');
  assert.equal(params(0).get('window'), '7d');
  assert.equal(params(0).get('description'), 'html');
  assert.equal(params(0).get('limit'), '100', 'half of the 200-job run, one page at a time');
  assert.equal(params(0).get('remote'), null);
  assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.ok(!calls.some((c) => c.url.includes(KEY)), 'the key never rides in a URL');
  assert.match(calls[0].headers['user-agent'], /TekJobs/);
});

test('a posting is normalized whole: employer link, description, place, pay a person can read', async () => {
  answers = [page([posting(7)])];
  const { jobs: [j] } = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.deepEqual(j, {
    id: 'tja:7', source: 'thejobsapi', company: 'Northwind Labs', title: 'Senior Design Engineer',
    url: 'https://careers.northwind.example/jobs/7', location: 'Austin, TX', remote: false,
    posted: '2026-12-20T15:00:00.000Z', descriptionHtml: '<p>Build the design system with React and TypeScript.</p>',
    salary: '$150k - $190k', department: '', employmentType: 'full time',
  });
  assert.deepEqual(parseSalary(j.salary), { min: 150000, max: 190000 }, 'an annual USD range is one the scorer reads');
});

test('a sparse posting stays honest: no pay invented, remote said plainly, the collected date when the employer gives none', async () => {
  answers = [page([posting(8, { organization: null, posted_at: null, locations: [], remote: true, work_arrangement: 'remote', employment_types: null, salary: null, description_html: null })])];
  const { jobs: [j] } = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.equal(j.company, 'Unknown');
  assert.equal(j.location, 'Remote');
  assert.equal(j.remote, true);
  assert.equal(j.posted, '2026-12-20T16:10:00.000Z');
  assert.equal(j.salary, '');
  assert.equal(j.descriptionHtml, '');
  assert.equal(j.employmentType, '');
});

test('a broken row cannot hide a usable posting on the same page', async () => {
  const link = 'https://careers.northwind.example/apply/4';
  answers = [page([null, posting(1, { title: ' ' }), posting(2, { url: 'javascript:void(0)' }),
    posting(4, { locations: {}, employment_types: 'FULL_TIME', url: null, apply_url: link })])];
  const r = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.deepEqual(r.jobs.map((j) => [j.id, j.url]), [['tja:4', link]]);
});

test('a transport failure or a malformed key cannot leak a credential', async () => {
  answers = [{ throws: new Error('invalid header: Bearer ' + KEY) }];
  const r = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.equal(r.ok, false);
  assert.ok(!r.error.includes(KEY));
  process.env.THEJOBSAPI_KEY = KEY + '\nextra';
  const bad = await fetchTheJobsAPI(criteria());
  assert.equal(bad.ok, false);
  assert.ok(!bad.error.includes(KEY));
  assert.equal(calls.length, 1);
});

test('several locations are joined once each', async () => {
  const at = (label) => ({ label, city: label.split(',')[0], country: 'US' });
  answers = [page([posting(9, { locations: [at('Austin, TX'), at('Denver, CO'), at('Austin, TX')] })])];
  const { jobs: [j] } = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.equal(j.location, 'Austin, TX; Denver, CO');
});

test('only an annual USD figure is written in dollars; every other figure keeps its currency and period and is never parsed as annual USD', async () => {
  const cases = [
    [{ min: 150000, max: 150000, currency: 'USD', period: 'YEAR' }, '$150k'],
    [{ min: null, max: 180000, currency: 'USD', period: 'YEAR' }, 'up to $180k'],
    [{ min: 120000, max: null, currency: 'USD', period: 'YEAR' }, 'from $120k'],
    [{ min: 102960, max: 120120, currency: 'CAD', period: 'YEAR' }, 'CAD 103k-120k'],
    [{ min: 70, max: 90, currency: 'USD', period: 'HOUR' }, 'USD 70-90 per hour'],
    [{ min: 22.5, max: null, currency: 'GBP', period: 'HOUR' }, 'GBP from 22.5 per hour'],
    [{ min: 4500, max: 5200, currency: 'EUR', period: 'MONTH' }, 'EUR 4500-5200 per month'],
    [{ min: null, max: null, currency: 'USD', period: 'YEAR' }, ''],
  ];
  answers = [page(cases.map(([salary], i) => posting(100 + i, { salary })))];
  const { jobs } = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.deepEqual(jobs.map((j) => j.salary), cases.map(([, shown]) => shown));
  for (const j of jobs.slice(3)) assert.equal(parseSalary(j.salary), null, `"${j.salary}" must not become an annual USD range`);
});

test('a short or empty page is not the end: the cursor is followed until it is null', async () => {
  answers = [page([posting(1)], '900'), page([], '500'), page([posting(2)], null)];
  const r = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.deepEqual(r.jobs.map((j) => j.id), ['tja:1', 'tja:2']);
  assert.deepEqual([0, 1, 2].map((i) => params(i).get('cursor')), [null, '900', '500']);
});

test('a search that never ends is given up after a fixed number of pages', async () => {
  answers = Array.from({ length: 8 }, (_, i) => page([], String(1000 - i)));
  const r = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.jobs, []);
  assert.equal(calls.length, 5);
});

test('maxJobs is a ceiling on jobs returned, shared between the searches, and limit never asks past it', async () => {
  const many = (from, n) => Array.from({ length: n }, (_, i) => posting(from + i));
  answers = [page(many(1, 3), '50'), page(many(4, 2), '40'), page(many(10, 5), '30')];
  const r = await fetchTheJobsAPI(criteria({ maxJobs: 10 }));
  assert.deepEqual(calls.map((_, i) => params(i).get('limit')), ['5', '2', '5'], 'five each; the second page asks only for what is left of the share');
  assert.equal(calls.length, 3, 'a full share ends the search even though a cursor remains');
  assert.equal(r.jobs.length, 10);
  assert.deepEqual([params(0).get('title'), params(1).get('title'), params(2).get('title')], ['"design engineer"', '"design engineer"', '"ux engineer"']);
});

test('with more searches than jobs allowed, the run still stops at the ceiling', async () => {
  answers = [page([posting(1)], '9'), page([posting(2)], '8')];
  const r = await fetchTheJobsAPI(criteria({ maxJobs: 2, queries: ['a', 'b', 'c', 'd'] }));
  assert.equal(calls.length, 2);
  assert.equal(r.jobs.length, 2);
});

test('the same posting under two terms is kept once, and still counted against the ceiling', async () => {
  answers = [page([posting(1), posting(2)]), page([posting(2), posting(3)])];
  const r = await fetchTheJobsAPI(criteria({ maxJobs: 4 }));
  assert.deepEqual(r.jobs.map((j) => j.id), ['tja:1', 'tja:2', 'tja:3']);
});

test('countries are searched one at a time; UK means GB; an unsupported one is refused before any request', async () => {
  answers = [page([posting(1)]), page([posting(2)])];
  await fetchTheJobsAPI(criteria({ countries: ['ca', 'UK', 'gb'], queries: ['design'] }));
  assert.deepEqual([params(0).get('country'), params(1).get('country')], ['CA', 'GB']);
  calls = [];
  const r = await fetchTheJobsAPI(criteria({ countries: ['fr'] }));
  assert.equal(r.ok, false);
  assert.match(r.error, /no supported country in thejobsapi\.countries \(have: US, CA, GB, AU, DE\)/);
  assert.equal(calls.length, 0);
});

test('queries written by hand are sent as written, and remote-only follows the profile unless set here', async () => {
  answers = [page([]), page([]), page([])];
  await fetchTheJobsAPI(criteria({ queries: ['design OR ux -intern', '  '] }, { location: { requireRemote: true } }));
  assert.equal(calls.length, 1, 'a blank query is dropped');
  assert.equal(params(0).get('title'), 'design OR ux -intern');
  assert.equal(params(0).get('remote'), 'true');
  await fetchTheJobsAPI(criteria({ queries: ['design'], remoteOnly: false }, { location: { requireRemote: true } }));
  assert.equal(params(1).get('remote'), null);
  await fetchTheJobsAPI({ titleTerms: { 'say "hello" engineer': 5 }, thejobsapi: {} });
  assert.equal(params(2).get('title'), '"say  hello  engineer"', 'a quote in a term cannot break out of the phrase');
});

test('nothing to search for, or a window the API does not have, is said before any request', async () => {
  const none = await fetchTheJobsAPI({ titleTerms: {}, thejobsapi: {} });
  assert.match(none.error, /no titleTerms and no thejobsapi\.queries/);
  const bad = await fetchTheJobsAPI(criteria({ window: '14d' }));
  assert.match(bad.error, /thejobsapi\.window must be one of 1h, 24h, 7d, 30d, 6m/);
  assert.equal(calls.length, 0);
});

test('a list written by hand as a single value is said plainly, not thrown', async () => {
  assert.equal((await fetchTheJobsAPI(criteria({ countries: 'US' }))).error, 'thejobsapi.countries must be a list, like ["US"]');
  assert.equal((await fetchTheJobsAPI(criteria({ queries: 'design engineer' }))).error, 'thejobsapi.queries must be a list, like ["design engineer"]');
  assert.equal(calls.length, 0);
});

test('a key that is refused, an ended trial and a used-up allowance each stop the run at once and say why', async () => {
  for (const [answer, says] of [
    [problem(401, { detail: 'Invalid API key.' }), /THEJOBSAPI_KEY was not accepted \(HTTP 401\)/],
    [problem(402, { detail: 'Trial ended.', billing_url: 'https://thejobsapi.com/dashboard/billing' }), /trial has ended and no plan is active \(HTTP 402\)/],
    [problem(429, { detail: 'Allowance used.', quota_exceeded: 'job' }, { 'retry-after': '1' }), /plan's job allowance is used up \(HTTP 429\)/],
  ]) {
    calls = []; answers = [answer];
    const r = await fetchTheJobsAPI(criteria());
    assert.equal(r.ok, false);
    assert.match(r.error, says);
    assert.match(r.error, /^1\/1 requests failed/);
    assert.equal(calls.length, 1, 'the second term is not tried, and a used-up allowance is not retried');
    assert.ok(!r.error.includes(KEY));
  }
});

test('a rate limit is waited out as told and asked once more; a second one stops the run', async () => {
  answers = [problem(429, { detail: 'Slow down.' }, { 'retry-after': '0' }), page([posting(1)])];
  const ok = await fetchTheJobsAPI(criteria({ queries: ['design'] }));
  assert.equal(ok.ok, true);
  assert.equal(ok.jobs.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, calls[1].url, 'the same request again');

  calls = []; answers = [problem(429, {}, { 'retry-after': '0' }), problem(429, {}, { 'retry-after': '0' })];
  const limited = await fetchTheJobsAPI(criteria());
  assert.equal(limited.ok, false);
  assert.match(limited.error, /2 requests failed \(rate limited \(HTTP 429\)\)/);
  assert.equal(calls.length, 2);

  calls = []; answers = [problem(429, {}, { 'retry-after': '3600' })];
  const long = await fetchTheJobsAPI(criteria());
  assert.equal(long.ok, false);
  assert.equal(calls.length, 1, 'an hour is not waited for inside a scan');
});

test('a country outside the plan is skipped for the rest of the run while the others are still read', async () => {
  answers = [problem(403, { detail: 'Your plan does not include GB.' }), page([posting(1)]), page([posting(2)])];
  const r = await fetchTheJobsAPI(criteria({ countries: ['GB', 'US'] }));
  assert.equal(r.ok, true);
  assert.deepEqual(calls.map((_, i) => params(i).get('country')), ['GB', 'US', 'US'], 'GB is asked once, not once per term');
  assert.deepEqual(r.jobs.map((j) => j.id), ['tja:1', 'tja:2']);

  calls = []; answers = [problem(403, { detail: 'Your plan does not include GB.' })];
  const only = await fetchTheJobsAPI(criteria({ countries: ['GB'] }));
  assert.match(only.error, /GB: Your plan does not include GB\. \(HTTP 403\)/);
});

test('a bad query, a server error and a timeout fail that search only; the error quotes the API and never the key', async () => {
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  answers = [problem(400, { detail: `Unbalanced quote in title. (${KEY})` }), problem(502), { throws: timeout }, page([posting(1)])];
  const r = await fetchTheJobsAPI(criteria({ queries: ['"design', 'ux', 'frontend', 'prototyper'] }));
  assert.equal(r.ok, true, 'the search that answered is kept');
  assert.equal(calls.length, 4);

  calls = []; answers = [problem(400, { detail: `Unbalanced quote in title. (${KEY})` })];
  const bad = await fetchTheJobsAPI(criteria({ queries: ['"design'] }));
  assert.equal(bad.error, '1/1 requests failed (HTTP 400: Unbalanced quote in title. ([key]))');

  calls = []; answers = [{ throws: timeout }];
  assert.match((await fetchTheJobsAPI(criteria({ queries: ['design'] }))).error, /\(timeout\)/);

  calls = []; answers = [{ status: 200, body: { unexpected: true } }];
  assert.match((await fetchTheJobsAPI(criteria({ queries: ['design'] }))).error, /HTTP 200/);
});

test('no new posting in the window is an answer, not a failure, and the result says it is recent postings only', async () => {
  answers = [page([]), page([])];
  const r = await fetchTheJobsAPI(criteria());
  assert.deepEqual(r, { ok: true, jobs: [], recentOnly: true });
  assert.equal(healthState(record({}, r)), 'zero');
  answers = [page([posting(1)]), page([])];
  assert.equal((await fetchTheJobsAPI(criteria())).recentOnly, true);
});

test('the free US sample uses literal titles, no credentials and the sample cursor', async () => {
  answers = [page([], 'day.1'), page([posting(2, { description_html: null, description_text: '<developer> & design' })])];
  answers[0].body.sample = { size: 214 };
  const result = await fetchTheJobsAPI(criteria({ mode: 'sample', countries: ['US', 'GB'], maxQueries: 1, remoteOnly: true }));
  assert.equal(result.sampleSize, 214);
  assert.equal(result.jobs[0].descriptionHtml, '&lt;developer&gt; &amp; design');
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(new Headers(call.headers).has('authorization'), false);
    assert.equal(call.url.split('?')[0], 'https://api.thejobsapi.com/v1/demo/jobs');
  }
  assert.deepEqual(Object.fromEntries(params(0)), { title: 'design engineer', limit: '100', remote: 'true' });
  assert.equal(params(1).get('cursor'), 'day.1');
});

test('sample mode works without a key and never falls back to the account', async () => {
  delete process.env.THEJOBSAPI_KEY;
  answers = [page([posting(1)])];
  assert.equal((await fetchTheJobsAPI(criteria({ mode: 'sample', maxQueries: 1 }))).jobs.length, 1);
  process.env.THEJOBSAPI_KEY = KEY;
  answers = [problem(403)];
  assert.equal((await fetchTheJobsAPI(criteria({ mode: 'sample' }))).ok, false);
  assert.equal((await fetchTheJobsAPI(criteria({ mode: 'sampl' }))).ok, false);
  assert.equal((await fetchTheJobsAPI(criteria({ mode: 'sample', countries: ['DE'] }))).ok, false);
  assert.equal(calls.length, 2);
});
