import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createDbPool, createDbService } from './services/db.js';
import { createS3Client, createStorageService } from './services/storage.js';
import { createApp } from './app.js';

async function withRetry(fn, label, attempts = 5, delayMs = 2000) {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts) throw err;
      console.warn(`[startup] ${label} attempt ${i}/${attempts} failed: ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Create a re-entry-safe graceful shutdown handler for HTTP, DB pool, and S3 client.
 */
export function createShutdownHandler({
  server,
  pool,
  s3,
  exit = process.exit,
  timeoutMs = 10000,
}) {
  let shuttingDown = false;

  return () => {
    if (shuttingDown) return Promise.resolve();
    shuttingDown = true;

    const timer = setTimeout(() => {
      console.error('[shutdown] forced exit after timeout');
      exit(1);
    }, timeoutMs);
    timer.unref?.();

    return new Promise((resolve) => {
      server.close(async () => {
        clearTimeout(timer);
        await pool.end().catch((err) => console.error('[shutdown] pool.end error:', err));
        s3?.destroy?.();
        exit(0);
        resolve();
      });
      server.closeIdleConnections?.();
    });
  };
}

async function main() {
  const config = loadConfig();
  const pool = createDbPool(config.databaseUrl);
  const db = createDbService(pool);
  const s3 = createS3Client(config);
  const storage = createStorageService(s3, config.s3Bucket);

  await withRetry(() => db.initDatabase(), 'initDatabase');
  await withRetry(() => storage.initBucket(), 'initBucket');

  const app = createApp({ config, db, storage });
  const server = app.listen(config.port, () => {
    console.log(`[server] listening on port ${config.port}`);
  });

  const shutdown = createShutdownHandler({ server, pool, s3 });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    console.error('[startup] fatal error:', err);
    process.exit(1);
  });
}
