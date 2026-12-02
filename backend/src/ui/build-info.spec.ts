import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getBackendBuildInfo } from './build-info.js';

describe('backend build info (stale-code detector)', () => {
  const now = Date.parse('2026-12-01T17:00:00.000Z');

  it('flags stale when compiled code is newer than the running process', () => {
    // process started 2.5h ago (14:30), dist rebuilt at 16:45
    const info = getBackendBuildInfo({
      nowMs: now,
      uptimeSec: 2.5 * 3600,
      distNewestMs: Date.parse('2026-12-01T16:45:00.000Z'),
    });
    assert.equal(info.stale, true);
    assert.equal(info.startedAt, '2026-12-01T14:30:00.000Z');
    assert.equal(info.distBuiltAt, '2026-12-01T16:45:00.000Z');
  });

  it('is fresh when the process started after the last build, or when there is no dist', () => {
    assert.equal(
      getBackendBuildInfo({ nowMs: now, uptimeSec: 60, distNewestMs: Date.parse('2026-12-01T16:00:00.000Z') }).stale,
      false
    );
    const noDist = getBackendBuildInfo({ nowMs: now, uptimeSec: 60, distNewestMs: null });
    assert.equal(noDist.stale, false);
    assert.equal(noDist.distBuiltAt, null);
  });
});
