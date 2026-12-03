import { call, seedTeam } from './helpers.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

seedTeam();

test('API поднимается, вход по тестовому пользователю', async () => {
  const r = await call(10, 'GET', '/api/me');
  assert.equal(r.code, 200);
  assert.equal(r.json.user.id, 10);
});
