const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MAX_TARGETS_PER_DAY,
  createDefaultState,
  rolloverTasks,
  addTarget,
  promoteCarryoverTask,
  WidgetStore
} = require('../src/main/store');
const { createAppIconPng } = require('../src/main/icon');

function runTests() {
  // 1. Strict 3-target limit
  let state = createDefaultState('2026-11-27');
  for (let i = 1; i <= 3; i += 1) {
    const res = addTarget(state, { title: `Target ${i}`, durationMinutes: i * 15 }, '2026-11-27');
    assert.strictEqual(res.ok, true, `Expected target ${i} to succeed`);
    state = res.state;
  }
  const fourth = addTarget(state, { title: 'Target 4', durationMinutes: 30 }, '2026-11-27');
  assert.strictEqual(fourth.ok, false, '4th target on same day must be rejected');
  assert.strictEqual(fourth.state.days['2026-11-27'].length, MAX_TARGETS_PER_DAY);

  // Mark target 1 complete; leave target 2 & 3 unfinished
  state.days['2026-11-27'][0].completed = true;

  // 2. Rollover to next day automatically carries unfinished tasks (2 & 3) into 2026-11-28
  const rolled = rolloverTasks(state, '2026-11-28');
  assert.strictEqual(rolled.addedCount, 2);
  assert.strictEqual(rolled.queuedCount, 0);
  assert.strictEqual(rolled.state.days['2026-11-28'].length, 2);
  assert.deepStrictEqual(
    rolled.state.days['2026-11-28'].map((t) => t.title),
    ['Target 2', 'Target 3']
  );
  assert.strictEqual(rolled.state.days['2026-11-28'][0].carriedFrom, '2026-11-27');

  // Re-running rollover on the same day must be idempotent
  const rolledAgain = rolloverTasks(rolled.state, '2026-11-28');
  assert.strictEqual(rolledAgain.addedCount, 0);
  assert.strictEqual(rolledAgain.state.days['2026-11-28'].length, 2);

  // 3. Overflow carryover queue when today already has 2 tasks and yesterday had 2 unfinished
  let overflowState = createDefaultState('2026-11-27');
  overflowState = addTarget(overflowState, { title: 'Old A', durationMinutes: 20 }, '2026-11-27').state;
  overflowState = addTarget(overflowState, { title: 'Old B', durationMinutes: 40 }, '2026-11-27').state;
  overflowState.days['2026-11-28'] = [
    { id: 't_today_1', title: 'Today 1', durationMinutes: 25, remainingSeconds: 1500, completed: false },
    { id: 't_today_2', title: 'Today 2', durationMinutes: 25, remainingSeconds: 1500, completed: false }
  ];
  const overflowRolled = rolloverTasks(overflowState, '2026-11-28');
  assert.strictEqual(overflowRolled.addedCount, 1);
  assert.strictEqual(overflowRolled.queuedCount, 1);
  assert.strictEqual(overflowRolled.state.days['2026-11-28'].length, 3);
  assert.strictEqual(overflowRolled.state.carryoverQueue.length, 1);
  assert.strictEqual(overflowRolled.state.carryoverQueue[0].title, 'Old B');

  // Promoting from carryoverQueue fails at cap, succeeds after removing one today task
  const blockedPromote = promoteCarryoverTask(overflowRolled.state, overflowRolled.state.carryoverQueue[0].id, '2026-11-28');
  assert.strictEqual(blockedPromote.ok, false);
  overflowRolled.state.days['2026-11-28'].pop();
  const okPromote = promoteCarryoverTask(overflowRolled.state, overflowRolled.state.carryoverQueue[0].id, '2026-11-28');
  assert.strictEqual(okPromote.ok, true);
  assert.strictEqual(okPromote.state.carryoverQueue.length, 0);
  assert.strictEqual(okPromote.state.days['2026-11-28'].length, 3);

  // 4. WidgetStore atomic persistence
  const tmpFile = path.join(os.tmpdir(), `sjn-test-${Date.now()}.json`);
  const store = new WidgetStore(tmpFile);
  store.updateSettings({ stickToScreen: true, theme: 'dark', opacity: 0.9 });
  const reloaded = new WidgetStore(tmpFile);
  assert.strictEqual(reloaded.getState().settings.stickToScreen, true);
  assert.strictEqual(reloaded.getState().settings.theme, 'dark');
  assert.strictEqual(reloaded.getState().settings.opacity, 0.9);
  fs.unlinkSync(tmpFile);

  // 5. Generated tray/app PNG icon starts with valid PNG magic signature
  const png = createAppIconPng(32);
  assert.strictEqual(Buffer.isBuffer(png), true);
  assert.strictEqual(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

  console.log('All store & rollover tests passed.');
}

runTests();
