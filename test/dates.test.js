import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { formatWhen } from '../public/i18n.js';

const at = (value, now, options = {}) => formatWhen(value, { lang: 'en', tz: 'UTC', now: Date.parse(now), ...options });

describe('One way to write a date', () => {
  test('today is a clock, the days beside it are a word, others a day and a month', () => {
    const now = '2026-06-10T12:00:00Z';
    assert.equal(at('2026-06-10T09:05:00Z', now), '09:05');
    assert.equal(at('2026-06-10T00:00:00Z', now), '00:00');
    assert.equal(at('2026-06-09T23:59:00Z', now), 'yesterday 23:59');
    assert.equal(at('2026-06-11T00:00:00Z', now), 'tomorrow 00:00');
    assert.equal(at('2026-06-03T09:05:00Z', now), '3 Jun');
    assert.equal(at('2026-06-03T09:05:00Z', now, { clock: true }), '3 Jun 09:05');
    assert.equal(at(null, now), 'never');
    assert.equal(at('not a date', now), 'not a date');
  });

  test('a year is written only from half a year away, and the turn of the year is no reason for one', () => {
    const now = '2026-12-31T12:00:00Z';
    assert.equal(at('2027-01-01T08:00:00Z', now), 'tomorrow 08:00');
    assert.equal(at('2027-01-04T08:00:00Z', now), '4 Jan');
    assert.equal(at('2026-07-15T08:00:00Z', now), '15 Jul');
    assert.equal(at('2026-05-03T08:00:00Z', now), '3 May 2026');
    assert.equal(at('2027-08-03T08:00:00Z', now, { clock: true }), '3 Aug 2027 08:00');
  });

  test('the day is the one in the time zone of the board', () => {
    const now = '2026-03-10T15:30:00Z';
    assert.equal(at('2026-03-10T14:30:00Z', now), '14:30');
    // Half past midnight on the 11th in Tokyo: an hour ago was yesterday there.
    assert.equal(at('2026-03-10T14:30:00Z', now, { tz: 'Asia/Tokyo' }), 'yesterday 23:30');
    // 23 hours long, the day the clocks go forward is still one day.
    assert.equal(at('2026-03-07T17:00:00Z', '2026-03-08T16:00:00Z', { tz: 'America/New_York' }), 'yesterday 12:00');
  });

  test('a day without a clock, as a to-do has', () => {
    const now = '2026-12-31T12:00:00Z';
    assert.equal(at('2026-12-31', now), 'today');
    assert.equal(at('2027-01-01', now), 'tomorrow');
    assert.equal(at('2027-01-09', now, { clock: true }), '9 Jan');
    assert.equal(at('2027-01-01', '2026-12-31T23:30:00Z', { tz: 'Asia/Tokyo' }), 'today');
  });

  test('Chinese', () => {
    const now = '2026-12-10T12:00:00Z';
    const zh = (value, options) => at(value, now, { lang: 'zh', ...options });
    assert.equal(zh('2026-12-03T09:05:00Z'), '12 \u6708 3 \u65e5');
    assert.equal(zh('2026-12-03T09:05:00Z', { clock: true }), '12 \u6708 3 \u65e5 09:05');
    assert.equal(zh('2026-12-09T09:05:00Z'), '\u6628\u5929 09:05');
    assert.equal(zh('2026-12-11'), '\u660e\u5929');
    assert.equal(zh('2025-12-03'), '2025 \u5e74 12 \u6708 3 \u65e5');
  });
});
