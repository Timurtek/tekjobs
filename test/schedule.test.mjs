import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TASK_NAME, windowsSchedule } from '../scraper/schedule.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const print = (...args) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), 'schedule', '--print', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  return (r.stdout || '') + (r.stderr || '');
};

test('the Windows task is made, then set to catch up on a morning the computer slept through', () => {
  const { create, catchUp } = windowsSchedule({ time: '06:45', script: 'C:\\Users\\A B\\tekjobs\\run.cmd' });
  assert.match(create, /\/SC DAILY \/ST 06:45 /);
  assert.ok(create.includes('\\"C:\\Users\\A B\\tekjobs\\run.cmd\\"'), 'a path with a space stays one argument');
  assert.match(catchUp, /-StartWhenAvailable/);
  for (const c of [create, catchUp]) {
    assert.ok(c.includes(TASK_NAME), 'both act on the same task');
    assert.ok(!c.includes('$'), 'a $ would be expanded when the command is pasted into PowerShell');
  }
});

test('schedule --print shows everything it would run on this system', () => {
  const out = print('--time', '06:45');
  if (process.platform === 'win32') {
    assert.match(out, /schtasks \/Create .*\/ST 06:45/);
    assert.match(out, /-StartWhenAvailable/);
    assert.doesNotMatch(out, /Installed/);
  } else {
    assert.match(out, /45 6 \* \* \* .*run\.sh/);
    assert.match(out, /cron skips a morning/);
  }
  assert.match(print('--time', '7am'), /--time wants HH:MM/);
});
