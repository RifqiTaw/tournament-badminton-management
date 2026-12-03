import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDatabase, runMigrations } from '@tournament/database';
import { config as loadDotenv } from 'dotenv';

// The monorepo keeps a single .env at the repo root; npm workspace scripts run with
// the workspace package as cwd, so the default dotenv/config (which only reads cwd)
// never finds it. Resolve the path explicitly instead of relying on cwd.
loadDotenv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') });

import { createApp } from './app.js';
import { createAuthService } from './application/auth-service.js';
import { createApplicationContext } from './application/context.js';
import { loadConfig } from './config.js';
import { createPublicCache, invalidatingPublisher } from './middleware/public-cache.js';
import { createRealtimeFeed } from './realtime/feed.js';
import { createRealtimeServer, createSocketRealtimePublisher } from './realtime/server.js';
import { createViewerCounter } from './realtime/viewers.js';

// Socket.IO's long-polling transport has known request/response races (e.g. a poll
// timing out the same tick a message flushes to it) that throw from deep inside
// engine.io, outside any Express error boundary. Without this, one such throw is an
// uncaught exception that kills the entire process — every in-flight HTTP request
// with it — which would violate the "HTTP stays up regardless of realtime" guarantee
// far more severely than the transport bug itself.
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception (process kept alive)', error);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection (process kept alive)', reason);
});

const config = loadConfig();
const connection = createDatabase(config.DATABASE_URL);
const httpServer = createServer();
const baseContext = createApplicationContext(config, connection.db, connection);
// Who has each tournament's public pages open: counted by the socket server, read by admins.
const viewers = createViewerCounter();
const io = createRealtimeServer(baseContext, createAuthService(baseContext), viewers);
// Public GETs are answered from a 3-second memory; every realtime publication empties it first.
const publicCache = createPublicCache();
// Signed-in screens that follow changes by asking (not by holding a connection) read this.
const realtimeFeed = createRealtimeFeed();
const realtime = invalidatingPublisher(createSocketRealtimePublisher(io, baseContext, realtimeFeed), publicCache.invalidate);
const context = createApplicationContext(config, connection.db, connection, realtime);
const app = createApp(context, { publicCache, realtimeFeed, viewers });
// Express must be attached before Socket.IO attaches, so engine.io captures it as the
// fallback handler for every path that isn't its own (see realtime/server.ts).
httpServer.on('request', app);
io.attach(httpServer);

// MIGRATE_ON_START is for hosts with no shell to run `npm run db:migrate` from (e.g. cPanel's
// Node.js Selector). Deliberately not a top-level await: Passenger loads this file with require(),
// which Node refuses for any ES module graph containing top-level await.
const migrated = config.MIGRATE_ON_START ? runMigrations(config.DATABASE_URL) : Promise.resolve();
migrated.then(
  () => {
    httpServer.listen(config.PORT, config.HOST, () => {
      console.log(`API listening on http://${config.HOST}:${config.PORT}`);
    });
  },
  (error: unknown) => {
    console.error('Database migration failed; not starting the API', error);
    process.exit(1);
  },
);

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}; shutting down`);
  io.close();
  httpServer.close(async () => {
    await connection.client.end();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
