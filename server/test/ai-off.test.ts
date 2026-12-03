import { call, outbox, clearOutbox, seedTeam, settle, db } from './helpers.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

const { aiChatOn } = await import('../src/aiSwitch.ts');
const { onTeamMessage } = await import('../src/troll.ts');
const { runDailyVkid } = await import('../src/aiBuddy.ts');

seedTeam();

test('нейронка в чате выключена по умолчанию', () => {
  assert.equal(aiChatOn(), false);
});

test('бот не отвечает на тег и не троллит', async () => {
  clearOutbox();
  await onTeamMessage({ userId: 10, name: 'Игрок10', text: '@bot ты тут?', messageId: 1, toBot: true });
  await settle();
  assert.deepEqual(outbox(), []);
});

test('вечерний вкид не постится, даже кнопкой админа', async () => {
  clearOutbox();
  await runDailyVkid(true);
  const r = await call(1, 'POST', '/api/admin/ai/vkid', {});
  assert.equal(r.code, 409);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM ai_posts').get() as { n: number }).n, 0);
  assert.deepEqual(outbox(), []);
});

test('тролля нельзя купить, магазин знает, что он выключен', async () => {
  const g = await call(10, 'GET', '/api/troll');
  assert.equal(g.json.enabled, false);
  const p = await call(10, 'POST', '/api/troll', {});
  assert.equal(p.code, 409);
});
