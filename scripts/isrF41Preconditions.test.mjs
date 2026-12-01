/**
 * D-77 (release D walk fix plan revision 9; walk W-698-2): the ISR build
 * check's F41 phases judge only what they set up. In one walk pass phase g
 * "every shell read held" answered in 13 ms and passed: no shell read was held
 * (the webhook's purge runs after its answer, so the read met the data cache),
 * and the probe state ran one interval out of step into phase i. Each phase now
 * waits for its precondition from the stub's own log, and a phase whose
 * precondition never held fails as "precondition not met", never as a pass.
 * Pure parts, fed planted inputs; namespace import, exports asserted first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as check from './isr-build-check.mjs';

const page = { status: 200, body: `<h2>${check.CHANGED_TEXT}</h2>` };
const rolled = { status: 200, body: `<h2>${check.ROLLED_PAGE_TEXT}</h2>` };

test('D-77 REFUSE: phase g fails as "precondition not met" when no shell read was held, never passing on 13 ms', () => {
  assert.equal(typeof check.checkHeldShell, 'function', 'checkHeldShell is exported');
  const failures = check.checkHeldShell({ read: page, elapsedMs: 13, heldReads: 0 });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /^F41 g precondition not met: no shell read was held/);
  assert.match(check.checkHeldShell({ read: page, elapsedMs: 13 }).join(' '), /precondition not met/, 'an unknown count is not met either');
});

test('D-77 ALLOW: phase g with a shell read held is judged on its answer, as before', () => {
  assert.equal(typeof check.checkHeldShell, 'function', 'checkHeldShell is exported');
  assert.deepEqual(check.checkHeldShell({ read: page, elapsedMs: 3_017, heldReads: 2 }), []);
});

test('D-77 REFUSE: phase h fails as not met when no shell read failed, and phase i when the saved version was never refused', () => {
  assert.equal(typeof check.checkShellDown, 'function', 'checkShellDown is exported');
  assert.match(check.checkShellDown({ read: page, downReads: 0 }).join(' '), /^F41 h precondition not met: no shell read failed/);
  assert.equal(typeof check.checkRefusedV, 'function', 'checkRefusedV is exported');
  const notMet = check.checkRefusedV({ rolled, kept: page, savedVRefused: false });
  assert.equal(notMet.length, 1);
  assert.match(notMet[0], /^F41 i precondition not met: no read carrying the saved version was refused, so K above L was not tested/);
  assert.deepEqual(check.checkRefusedV({ rolled, kept: page, savedVRefused: true }), [], 'ALLOW: met, both pages answer');
});

test('D-77: a phase starts when the probe slot is free by the stub\'s log, not after a fixed wait', async () => {
  assert.equal(typeof check.probeSlotFree, 'function', 'probeSlotFree is exported');
  let clock = 100_000;
  const sleeps = [];
  const deps = { now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; } };
  // The last probe was 1 s ago: it waits the rest of the slot, in steps, then starts.
  assert.equal(await check.probeSlotFree({ versionAskedAt: clock - 1_000 }, deps), true);
  assert.equal(clock - (100_000 - 1_000), check.PROBE_SLOT_MS, 'started exactly when the slot freed');
  assert.ok(sleeps.length > 1);
  // No probe for longer than the slot: it starts at once.
  sleeps.length = 0;
  assert.equal(await check.probeSlotFree({ versionAskedAt: clock - 60_000 }, deps), true);
  assert.equal(sleeps.length, 0, 'no wait when the slot is already free');
  // A probe that keeps being asked (the slot never frees): false at the ceiling.
  const busy = { get versionAskedAt() { return clock; } };
  assert.equal(await check.probeSlotFree(busy, { ...deps, ceilingMs: 2_000 }), false);
});
