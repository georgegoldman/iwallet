import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCenteredScrollTop, shouldInstantScroll } from './chatScroll';

test('computeCenteredScrollTop centers a target turn cleanly and clamps within scroll bounds', () => {
  const top = computeCenteredScrollTop({
    containerScrollTop: 2000,
    containerTop: 100,
    containerHeight: 600,
    containerScrollHeight: 5000,
    targetTop: -800,
    targetHeight: 120,
  });
  // targetOffsetInScroll = 2000 + (-800 - 100) = 1100; center offset = (600 - 120) / 2.4 = 200 -> 900
  assert.equal(top, 900);

  // Clamps to 0 at top of chat
  const clampedTop = computeCenteredScrollTop({
    containerScrollTop: 100,
    containerTop: 100,
    containerHeight: 600,
    containerScrollHeight: 5000,
    targetTop: 110,
    targetHeight: 80,
  });
  assert.equal(clampedTop, 0);

  // Clamps to maxScrollTop at bottom of chat
  const clampedBottom = computeCenteredScrollTop({
    containerScrollTop: 4200,
    containerTop: 100,
    containerHeight: 600,
    containerScrollHeight: 5000,
    targetTop: 900,
    targetHeight: 80,
  });
  assert.equal(clampedBottom, 4400);
});

test('shouldInstantScroll snaps immediately for far jumps and glides for nearby hops', () => {
  // Viewport height 700 -> threshold = 945px
  assert.equal(shouldInstantScroll(5000, 1200, 700), true);
  assert.equal(shouldInstantScroll(1000, 1400, 700), false);
  assert.equal(shouldInstantScroll(1000, 1945, 700), false);
  assert.equal(shouldInstantScroll(1000, 1946, 700), true);

  // Small mobile viewport enforces minimum 480px threshold
  assert.equal(shouldInstantScroll(500, 900, 300), false);
  assert.equal(shouldInstantScroll(500, 1000, 300), true);
});
