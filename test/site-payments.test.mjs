import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKU, isJobPostingSession } from '../site/src/lib/sku.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('only a job posting purchase is this site\'s: the Stripe account is shared, and the webhook hears every sale', () => {
  assert.equal(isJobPostingSession({ metadata: { sku: SKU.jobPosting, userId: 'u1', postingId: 'p1' } }), true);
  assert.equal(isJobPostingSession({ metadata: { sku: 'snapshot', userId: 'u1' } }), false, 'another product with the same metadata shape');
  assert.equal(isJobPostingSession({ metadata: { trial_app: 'astrosense' } }), false);
  assert.equal(isJobPostingSession({ metadata: {} }), false);
  assert.equal(isJobPostingSession({ metadata: null }), false);
  assert.equal(isJobPostingSession({}), false);
});

// firebase-admin 14 brings jwks-rsa 4, which require()s a jose that ships only as an ES module. Vercel's runtime
// refuses that, and every page that touches sign-in answered 500 from 2026-10-07 to 2027-01-01 while the build
// and its checks stayed green. The lockfile is where it shows, so the lockfile is what this reads.
test('the jose that jwks-rsa loads can be require()d, or every signed-in page is a 500 on Vercel', () => {
  const { packages } = JSON.parse(fs.readFileSync(path.join(ROOT, 'site', 'package-lock.json'), 'utf8'));
  assert.ok(packages['node_modules/jwks-rsa'], 'jwks-rsa is in the tree (if it is gone, this test can go too)');
  const jose = packages['node_modules/jwks-rsa/node_modules/jose'] || packages['node_modules/jose'];
  const major = Number(jose.version.split('.')[0]);
  assert.ok(major < 6, `jwks-rsa ${packages['node_modules/jwks-rsa'].version} would load jose ${jose.version}, which has no CommonJS build`);
});
