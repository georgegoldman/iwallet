import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDayDivider,
  formatMessageDateTime,
  formatReceiptDateTime,
  formatRelativeDateTime,
  formatTooltipFullDateTime,
  getLocalDayDiff,
  getLocalDayKey,
  hasExplicitCalendarDate,
  msUntilNextLocalMidnight,
  resolveMessageTimestampMs,
} from './chatTimestamps';

// Construct deterministic local-timezone reference timestamps so assertions
// pass regardless of the host machine's timezone.
const LOCAL_NOW = new Date(2026, 10, 30, 20, 15, 0).getTime(); // Mon, Nov 30, 2026 8:15 PM local
const LOCAL_TODAY_EARLIER = new Date(2026, 10, 30, 13, 28, 42).getTime(); // Mon, Nov 30, 2026 1:28:42 PM local
const LOCAL_YESTERDAY = new Date(2026, 10, 29, 21, 51, 0).getTime(); // Sun, Nov 29, 2026 9:51 PM local
const LOCAL_OLDER = new Date(2026, 10, 27, 19, 33, 0).getTime(); // Fri, Nov 27, 2026 7:33 PM local

test('resolveMessageTimestampMs accepts epoch ms and ISO/dated strings, rejects bare clock strings', () => {
  assert.equal(resolveMessageTimestampMs(LOCAL_TODAY_EARLIER, '01:28 PM'), LOCAL_TODAY_EARLIER);

  const iso = '2026-11-30T19:15:42.000Z';
  assert.equal(resolveMessageTimestampMs(undefined, iso), Date.parse(iso));

  const humanDated = 'Nov 30, 2026 · 1:28 PM';
  assert.ok(resolveMessageTimestampMs(undefined, humanDated) !== null);
  assert.ok(resolveMessageTimestampMs(String(LOCAL_TODAY_EARLIER), undefined) === LOCAL_TODAY_EARLIER);
  assert.ok(resolveMessageTimestampMs(undefined, 'Mon, Nov 30, 2026 · 1:28 PM') !== null);
  assert.ok(resolveMessageTimestampMs(undefined, '11/30/2026, 1:28 PM') !== null);
  assert.equal(hasExplicitCalendarDate(humanDated), true);
  assert.equal(hasExplicitCalendarDate('01:28 PM'), false);

  // Bare clock-only strings must NOT be parsed as today
  assert.equal(resolveMessageTimestampMs(undefined, '01:28 PM'), null);
  assert.equal(resolveMessageTimestampMs(null, '09:51 PM'), null);
  assert.equal(resolveMessageTimestampMs(undefined, 'Earlier'), null);
});

test('formatDayDivider labels Today, Yesterday, older calendar dates, and undated legacy turns', () => {
  const today = formatDayDivider(LOCAL_TODAY_EARLIER, null, LOCAL_NOW);
  assert.equal(today.isToday, true);
  assert.equal(today.isYesterday, false);
  assert.equal(today.isUndated, false);
  assert.equal(today.key, '2026-11-30');
  assert.equal(today.label, 'Today · Mon, Nov 30, 2026');

  const yesterday = formatDayDivider(LOCAL_YESTERDAY, null, LOCAL_NOW);
  assert.equal(yesterday.isToday, false);
  assert.equal(yesterday.isYesterday, true);
  assert.equal(yesterday.key, '2026-11-29');
  assert.equal(yesterday.label, 'Yesterday · Sun, Nov 29, 2026');

  const older = formatDayDivider(LOCAL_OLDER, null, LOCAL_NOW);
  assert.equal(older.isToday, false);
  assert.equal(older.isYesterday, false);
  assert.equal(older.key, '2026-11-27');
  assert.equal(older.label, 'Fri, Nov 27, 2026');

  const undated = formatDayDivider(undefined, '09:51 PM', LOCAL_NOW);
  assert.equal(undated.isUndated, true);
  assert.equal(undated.isToday, false);
  assert.equal(undated.key, 'undated');
  assert.equal(undated.label, 'Earlier');
});

test('getLocalDayDiff and formatDayDivider handle year boundaries cleanly (Dec 31 -> Jan 1)', () => {
  const jan1 = new Date(2027, 0, 1, 0, 5, 0).getTime();
  const dec31 = new Date(2026, 11, 31, 23, 55, 0).getTime();
  assert.equal(getLocalDayKey(dec31), '2026-12-31');
  assert.equal(getLocalDayKey(jan1), '2027-01-01');
  assert.equal(getLocalDayDiff(dec31, jan1), 1);

  const divider = formatDayDivider(dec31, null, jan1);
  assert.equal(divider.isYesterday, true);
  assert.equal(divider.label, 'Yesterday · Thu, Dec 31, 2026');
});

test('formatMessageDateTime includes full calendar date and time, with safe legacy fallback', () => {
  const formatted = formatMessageDateTime(LOCAL_TODAY_EARLIER, '01:28 PM');
  assert.ok(formatted.startsWith('Nov 30, 2026 · '), `Unexpected format: ${formatted}`);
  assert.ok(/28/.test(formatted), `Expected minute 28 in ${formatted}`);

  // Legacy message without createdAtMs keeps its saved fallback honestly
  assert.equal(formatMessageDateTime(undefined, '09:51 PM'), '09:51 PM');
  assert.equal(formatMessageDateTime(undefined, undefined), 'Earlier');
});

test('formatRelativeDateTime includes Today/Yesterday + full date + time', () => {
  const todayStr = formatRelativeDateTime(LOCAL_TODAY_EARLIER, null, LOCAL_NOW);
  assert.ok(todayStr.startsWith('Today · Nov 30, 2026 · '), `Unexpected: ${todayStr}`);

  const yestStr = formatRelativeDateTime(LOCAL_YESTERDAY, null, LOCAL_NOW);
  assert.ok(yestStr.startsWith('Yesterday · Nov 29, 2026 · '), `Unexpected: ${yestStr}`);

  const olderStr = formatRelativeDateTime(LOCAL_OLDER, null, LOCAL_NOW);
  assert.ok(olderStr.startsWith('Nov 27, 2026 · '), `Unexpected: ${olderStr}`);

  assert.equal(formatRelativeDateTime(undefined, '03:15 PM', LOCAL_NOW), '03:15 PM');
});

test('formatReceiptDateTime formats ISO timestamps locally and enriches legacy time-only strings from parent turn', () => {
  const iso = new Date(LOCAL_TODAY_EARLIER).toISOString();
  const isoFormatted = formatReceiptDateTime(iso, undefined, LOCAL_NOW);
  assert.ok(isoFormatted.startsWith('Today · Nov 30, 2026 · '), `Unexpected ISO receipt: ${isoFormatted}`);
  assert.ok(isoFormatted.includes('42'), `Expected seconds in ISO receipt: ${isoFormatted}`);

  const legacyWithParent = formatReceiptDateTime('09:51:10 PM', LOCAL_YESTERDAY, LOCAL_NOW);
  assert.equal(legacyWithParent, 'Yesterday · Nov 29, 2026 · 09:51:10 PM');

  const legacyOrphan = formatReceiptDateTime('09:51:10 PM', undefined, LOCAL_NOW);
  assert.equal(legacyOrphan, '09:51:10 PM');
});

test('formatTooltipFullDateTime returns weekday + date + seconds and undefined when undated', () => {
  const tip = formatTooltipFullDateTime(LOCAL_TODAY_EARLIER);
  assert.ok(tip && tip.includes('Mon') && tip.includes('Nov 30, 2026') && tip.includes('42'));
  assert.equal(formatTooltipFullDateTime(undefined, '01:28 PM'), undefined);
});

test('msUntilNextLocalMidnight schedules rollover right after 00:00:00 next local day', () => {
  const late = new Date(2026, 10, 30, 23, 59, 50, 0).getTime();
  const wait = msUntilNextLocalMidnight(late);
  assert.equal(wait, 10_500);
});
