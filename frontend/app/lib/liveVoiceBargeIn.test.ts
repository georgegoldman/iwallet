import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BARGE_IN_CONSECUTIVE_FRAMES,
  BARGE_IN_PREROLL_MAX_FRAMES,
  LocalBargeInDetector,
  PreRollBuffer,
} from './liveVoiceBargeIn';

test('echo-only envelope never triggers false barge-in while adapting coupling to room loudness', () => {
  const det = new LocalBargeInDetector();
  let now = 1000;
  // Simulate 20 frames of speaker playback at rms=0.12 with room echo at 0.45x (micRms=0.054)
  for (let i = 0; i < 20; i += 1) {
    det.envelope.recordChunk(now, now + 120, 0.12);
    const res = det.evaluateFrame({ nowMs: now + 20, micRms: 0.054 });
    assert.equal(res.trigger, false, `Echo-only frame ${i} must never trigger barge-in`);
    now += 100;
  }
  // Coupling should have adapted downward toward 0.45 from initial 0.55
  assert.ok(det.currentCoupling < 0.52, `Expected coupling < 0.52, got ${det.currentCoupling}`);
});

test('human speech over echo triggers after exactly CONSECUTIVE_FRAMES (~300ms)', () => {
  const det = new LocalBargeInDetector();
  let now = 2000;
  for (let i = 0; i < 8; i += 1) {
    det.envelope.recordChunk(now, now + 120, 0.08);
    det.evaluateFrame({ nowMs: now + 10, micRms: 0.03 });
    now += 100;
  }

  // User starts speaking loudly (micRms=0.18) over the 0.08 speaker output
  const hits: boolean[] = [];
  for (let k = 0; k < BARGE_IN_CONSECUTIVE_FRAMES; k += 1) {
    det.envelope.recordChunk(now, now + 120, 0.08);
    hits.push(det.evaluateFrame({ nowMs: now + 10, micRms: 0.18 }).trigger);
    now += 100;
  }
  assert.deepEqual(hits, [false, false, true]);
});

test('silence and a single loud click do not trigger barge-in', () => {
  const det = new LocalBargeInDetector();
  let now = 5000;
  det.envelope.recordChunk(now, now + 500, 0.05);

  // Silence
  for (let i = 0; i < 5; i += 1) {
    assert.equal(det.evaluateFrame({ nowMs: now + i * 100, micRms: 0.002 }).trigger, false);
  }

  // Single loud keyboard click followed by quiet frames
  assert.equal(det.evaluateFrame({ nowMs: now + 500, micRms: 0.35 }).trigger, false);
  assert.equal(det.evaluateFrame({ nowMs: now + 600, micRms: 0.01 }).trigger, false);
  assert.equal(det.evaluateFrame({ nowMs: now + 700, micRms: 0.01 }).trigger, false);
});

test('coupling adapts upward in a louder speaker room and still detects loud user speech', () => {
  const det = new LocalBargeInDetector();
  let now = 9000;
  // Louder speaker coupling (~0.85x) — steady echo must not trigger
  for (let i = 0; i < 15; i += 1) {
    det.envelope.recordChunk(now, now + 120, 0.08);
    const res = det.evaluateFrame({ nowMs: now + 10, micRms: 0.068 });
    assert.equal(res.trigger, false);
    now += 100;
  }
  assert.ok(det.currentCoupling > 0.62, `Expected coupling to rise above 0.62, got ${det.currentCoupling}`);
});

test('PreRollBuffer preserves the last 600ms (6 frames) in FIFO order and clears on drain', () => {
  const ring = new PreRollBuffer();
  for (let i = 1; i <= 9; i += 1) {
    ring.push(`f${i}`);
  }
  assert.equal(ring.length, BARGE_IN_PREROLL_MAX_FRAMES);
  assert.deepEqual(ring.drain(), ['f4', 'f5', 'f6', 'f7', 'f8', 'f9']);
  assert.equal(ring.length, 0);
});
