// Preloaded into a scan under test (node --import): the scan's only door to the network answers from a file.
// Each request to The Jobs API takes the next page listed in THEJOBSAPI_STUB_PAGES and is written to
// THEJOBSAPI_STUB_LOG; a request to anywhere else fails the scan, which is how the test knows it stayed offline.
import fs from 'node:fs';

const pages = JSON.parse(fs.readFileSync(process.env.THEJOBSAPI_STUB_PAGES, 'utf8'));
let next = 0;

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.origin !== 'https://api.thejobsapi.com') throw new Error(`the scan under test reached for ${u.origin}`);
  fs.appendFileSync(process.env.THEJOBSAPI_STUB_LOG, `${JSON.stringify({ url: u.href, authorization: init.headers?.authorization || '' })}\n`);
  const body = pages[next++] ?? { jobs: [], next_cursor: null };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
