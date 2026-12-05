import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { config } from './config.ts';
import { authenticate } from './auth.ts';
import arcadeRoutes from './routes/arcade.ts';
import meRoutes from './routes/me.ts';
import eventRoutes from './routes/events.ts';
import honorariaRoutes from './routes/honoraria.ts';
import financeRoutes from './routes/finance.ts';
import sharpeningRoutes from './routes/sharpening.ts';
import adminRoutes from './routes/admin.ts';
import devRoutes from './routes/dev.ts';
import authRoutes from './routes/auth.ts';
import consoleRoutes from './routes/console.ts';
import feeRoutes from './routes/fees.ts';
import peopleRoutes from './routes/people.ts';
import { avatarsDir } from './profile.ts';

/**
 * Два фронта — два порта, одно API и одна база:
 *  PORT          — мини-приложение для игроков (web/dist) + API
 *  CONSOLE_PORT  — веб-консоль для админов и тренера (console/dist) + то же API
 * В разработке фронты крутит Vite (5180 и 5181), а сюда проксирует /api.
 */
export async function buildServer(staticDir: string | null) {
  const app = Fastify({ logger: { level: 'warn' } });
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  if (config.devAuth) await app.register(devRoutes);
  await app.register(authRoutes);
  await app.register(fastifyStatic, {
    root: path.resolve(import.meta.dirname, '../../arcade/public'),
    prefix: '/api/rink/assets/',
    decorateReply: false,
  });
  await app.register(async (api) => {
    api.addHook('preHandler', authenticate);
    await api.register(meRoutes);
    await api.register(arcadeRoutes);
    await api.register(eventRoutes);
    await api.register(financeRoutes);
    await api.register(honorariaRoutes);
    await api.register(sharpeningRoutes);
    await api.register(adminRoutes);
    await api.register(consoleRoutes);
    await api.register(feeRoutes);
    await api.register(peopleRoutes);
  });
  // фото игроков — без входа (их показывают <img>), имя файла случайное
  app.get<{ Params: { name: string } }>('/api/avatars/:name', async (req, reply) => {
    const name = path.basename(req.params.name);
    const file = path.join(avatarsDir, name);
    if (!existsSync(file)) return reply.code(404).send({ error: 'Нет фото' });
    const ext = path.extname(name);
    reply.header('content-type', ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg');
    reply.header('cache-control', 'public, max-age=31536000, immutable');
    return reply.send(createReadStream(file));
  });
  app.get('/healthz', async () => ({ ok: true }));
  if (staticDir && existsSync(staticDir)) {
    await app.register(fastifyStatic, { root: staticDir });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/') ? reply.code(404).send({ error: 'Not found' }) : reply.sendFile('index.html'),
    );
  }
  return app;
}
