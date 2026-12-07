import { startServer } from './server';

const running = await startServer();

const shutdown = () => {
  void running.close().finally(() => {
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
