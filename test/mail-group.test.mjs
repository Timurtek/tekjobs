// One application, several emails: the group speaks with its strongest email and confirms once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupItems, reconcile } from '../app/server/mail-check.mjs';

const notes = [{ id: 'Meridian Pay - Design Engineer (1)', company: 'Meridian Pay', title: 'Design Engineer', status: 'new', score: 87 }];
const mail = (o) => ({ company: 'Meridian Pay', role: 'Design Engineer', kind: 'confirmation', date: '2026-09-09', gist: 'g', from: 'x', messageId: 'm' + Math.random().toString(36).slice(2, 8), subject: 's', ...o });

test('emails about the same application collapse to one group led by the strongest kind', () => {
  const items = reconcile([
    mail({ kind: 'confirmation', date: '2026-09-01' }),
    mail({ kind: 'scheduling', date: '2026-09-09' }),
    mail({ kind: 'advance', date: '2026-09-10' }),
    mail({ kind: 'scheduling', date: '2026-09-11' }),
    mail({ company: 'Brightline Studio', role: '', kind: 'confirmation', date: '2026-09-16' }),
    mail({ company: 'Brightline Studio', role: '', kind: 'confirmation', date: '2026-09-17' }),
    mail({ company: 'Verdant', role: 'Principal Designer', kind: 'confirmation', date: '2026-09-17' }),
    mail({ company: 'Verdant', role: 'Principal Designer', kind: 'rejection', date: '2026-09-21' }),
  ], notes);
  const groups = groupItems(items);
  assert.equal(groups.length, 3);
  const [verdant, meridian, brightline] = groups;   // rejection first, then interview signals, then confirmations
  assert.equal(verdant.company, 'Verdant'); assert.equal(verdant.kind, 'rejection'); assert.equal(verdant.count, 2); assert.deepEqual(verdant.suggestion, { action: 'create', status: 'rejected', appliedOn: '2026-09-21' });
  assert.equal(meridian.company, 'Meridian Pay'); assert.equal(meridian.count, 4); assert.ok(['advance', 'scheduling'].includes(meridian.kind)); assert.equal(meridian.first, '2026-09-01'); assert.equal(meridian.date, '2026-09-11');
  assert.deepEqual(meridian.suggestion, { action: 'status', status: 'interviewing' });
  assert.equal(meridian.match, 'exact');
  assert.equal(brightline.count, 2); assert.equal(brightline.kind, 'confirmation');
});

test('confirmed and dismissed emails leave the groups', () => {
  const items = reconcile([mail({}), mail({})], notes);
  items[0].state = 'confirmed';
  assert.equal(groupItems(items).length, 1);
  assert.equal(groupItems(items)[0].count, 1);
});
