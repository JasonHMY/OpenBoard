import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freePort, reservePort, startBoard } from './helpers.js';

test('a board that fails to start gives its reserved port back', async () => {
  // One setting the configuration check refuses, one that only fails when the app starts.
  for (const bad of [{ BOARD_TZ: 'Nowhere/City' }, { DATABASE_URL: 'sqlite:/dev/null/board.db' }]) {
    const port = await freePort();
    await assert.rejects(startBoard({ BOARD_PORT: String(port), ...bad }));
    const again = await reservePort(port);
    await new Promise((resolve) => again.close(resolve));
  }
});
