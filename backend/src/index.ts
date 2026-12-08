import { config } from './config.js';
import { createAppServer } from './server.js';

const instance = createAppServer(config.dbPath);

instance.httpServer.listen(config.port, config.host, () => {
  console.log(
    `[Shotcaller Backend] Listening on http://${config.host}:${config.port} (SQLite: ${config.dbPath})`,
  );
});

const shutdown = async (signal: string): Promise<void> => {
  console.log(`[Shotcaller Backend] Shutting down (${signal})...`);
  await instance.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
