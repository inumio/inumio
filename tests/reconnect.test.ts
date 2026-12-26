import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RECONNECT_INITIAL_MS,
  RECONNECT_MAX_MS,
  ReconnectSchedule,
} from '../src/client/reconnect-schedule.js';

const middle = () => 0.5;

test('reconnect waits double up to the cap', () => {
  const schedule = new ReconnectSchedule();
  const delays = Array.from({ length: 8 }, () => schedule.nextDelay(middle));
  assert.deepEqual(delays, [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
});

test('reconnect waits vary by at most twenty percent and never exceed the cap', () => {
  const shortest = new ReconnectSchedule();
  const longest = new ReconnectSchedule();
  for (let step = 0; step < 7; step += 1) {
    const delayed = shortest.nextDelay(() => 0);
    const hastened = longest.nextDelay(() => 1);
    const nominal = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_INITIAL_MS * 2 ** Math.min(step, 5),
    );
    assert.ok(delayed >= Math.round(nominal * 0.8));
    assert.ok(hastened <= Math.round(nominal * 1.2));
    assert.ok(hastened <= RECONNECT_MAX_MS);
    assert.ok(delayed <= hastened);
  }
});

test('only a stable connection resets the retry progression', () => {
  const schedule = new ReconnectSchedule();
  assert.equal(schedule.nextDelay(middle), 1_000);
  assert.equal(schedule.nextDelay(middle), 2_000);

  // A connection that opens and closes quickly leaves the climb in progress.
  schedule.connectionEnded(9_999);
  assert.equal(schedule.nextDelay(middle), 4_000);

  schedule.connectionEnded(10_000);
  assert.equal(schedule.nextDelay(middle), RECONNECT_INITIAL_MS);
});

test('a new session starts the progression again', () => {
  const schedule = new ReconnectSchedule();
  schedule.nextDelay(middle);
  schedule.nextDelay(middle);
  schedule.reset();
  assert.equal(schedule.nextDelay(middle), RECONNECT_INITIAL_MS);
});
