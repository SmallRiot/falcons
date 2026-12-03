import path from 'node:path';
import { existsSync } from 'node:fs';
import { config } from './config.ts';
import { buildServer } from './app.ts';
import { resolveBotUsername, startPolling } from './telegram.ts';
import { startReminders } from './reminders.ts';

if (config.devAuth) console.warn('⚠️  DEV_AUTH=1 — вход без Telegram включён. Не используйте в проде.');
await resolveBotUsername();
if (config.testChatId) console.warn(`🧪 TEST_CHAT_ID задан — все сообщения бота уходят на ${config.testChatId}`);

const root = path.resolve(import.meta.dirname, '../..');
const mini = await buildServer(path.join(root, 'web/dist'));
await mini.listen({ port: config.port, host: config.host });
console.log(`🦅 Мини-приложение + API: http://localhost:${config.port}`);

const consoleDist = path.join(root, 'console/dist');
if (existsSync(consoleDist)) {
  const cons = await buildServer(consoleDist);
  await cons.listen({ port: config.consolePort, host: config.host });
  console.log(`🖥  Консоль + API: http://localhost:${config.consolePort}`);
}

void startPolling();
startReminders();
