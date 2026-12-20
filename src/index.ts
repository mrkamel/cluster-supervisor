import cluster from 'node:cluster';
import type { Worker } from 'node:cluster';

export type { Worker };

export type Message = Record<string, any>;

export type LogEntry = { message: string, [key: string]: unknown };

export type Logger = {
  info: (log: LogEntry) => void,
  error: (log: LogEntry) => void,
};

export type PrimaryOptions = {
  onMessage?: (worker: Worker, message: Message) => Promise<void>,
  onWorkerReady?: (worker: Worker) => Promise<void>,
  onWorkerExit?: (worker: Worker, code: number | null, signal: string | null) => Promise<void>,
  onBeforeShutdown?: () => Promise<void>,
  onShutdown?: () => Promise<void>,
};

export type WorkerOptions = {
  work?: () => Promise<void>,
  onMessage?: (message: Message) => Promise<void>,
  onShutdown?: () => Promise<void>,
};

export type CreateClusterOptions = {
  numWorkers: number,
  logger?: Logger,
  primary?: () => Promise<PrimaryOptions>,
  worker: () => Promise<WorkerOptions>,
};

const consoleLogger: Logger = {
  info: (log) => console.info(log),
  error: (log) => console.error(log),
};

function parseMessage(message: string): [Error, null] | [null, Message] {
  try {
    return [null, JSON.parse(message)];
  } catch (error) {
    return [error instanceof Error ? error : new Error(String(error)), null];
  }
}

export async function createCluster(options: CreateClusterOptions) {
  const logger = options.logger ?? consoleLogger;

  if (cluster.isPrimary) {
    const primaryOptions = await options.primary?.();

    let stopping = false;
    let workers = [...new Array(options.numWorkers)].map((_, index) => ({ worker: cluster.fork({ WORKER_INDEX: `${index}` }), isReady: false, index }));

    cluster.on('message', async (worker, message: string) => {
      const [parseError, parsedMessage] = parseMessage(message);

      if (parseError) {
        logger.error({ message: 'Failed to parse message from worker', error: parseError, rawMessage: message });
        return;
      }

      if (parsedMessage.type === 'ready') {
        logger.info({ message: `Worker #${worker.id} is ready` });

        const item = workers.find(item => item.worker.id === worker.id);

        if (!item) return;

        item.isReady = true;

        await primaryOptions?.onWorkerReady?.(worker);

        // We are about to shut down, so tell the new worker to also shut down
        if (stopping) worker.send(JSON.stringify({ type: 'shutdown' }));

        return;
      }

      await primaryOptions?.onMessage?.(worker, parsedMessage);
    });

    cluster.on('exit', async (worker, code, signal) => {
      logger.info({ message: `Worker #${worker.id} exited with code ${code} and signal ${signal}` });

      const item = workers.find(item => item.worker.id === worker.id);

      if (!item) {
        logger.error({ message: `Could not find worker with id ${worker.id} in workers list` });
        return;
      }

      workers = workers.filter(item => item.worker.id !== worker.id);

      if (stopping) {
        if (workers.length === 0) {
          logger.info({ message: 'All workers have exited' });

          await primaryOptions?.onShutdown?.();

          process.exit(0);
        }

        return;
      }

      await primaryOptions?.onWorkerExit?.(worker, code, signal);

      workers.push({ worker: cluster.fork({ WORKER_INDEX: `${item.index}` }), index: item.index, isReady: false });
    });

    async function shutdown() {
      if (stopping) return;

      logger.info({ message: 'Stopping workers gracefully' });

      stopping = true;

      await primaryOptions?.onBeforeShutdown?.();

      workers.forEach((item) => {
        item.worker.send(JSON.stringify({ type: 'shutdown' }));
      });
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    return { shutdown };
  } else if (cluster.isWorker) {
    const workerOptions = await options.worker();

    let stopping = false;

    async function shutdown() {
      if (stopping) return;

      logger.info({ message: `Worker #${cluster.worker?.id} is shutting down` });

      stopping = true;

      await workerOptions.onShutdown?.();

      process.exit(0);
    }

    process.send?.(JSON.stringify({ type: 'ready' }));

    process.on('message', async (message: string) => {
      const [parseError, parsedMessage] = parseMessage(message);

      if (parseError) {
        logger.error({ message: 'Failed to parse message from primary', error: parseError, rawMessage: message });
        return;
      }

      if (parsedMessage.type === 'shutdown') {
        await shutdown();
        return;
      }

      await workerOptions.onMessage?.(parsedMessage);
    });

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    await workerOptions.work?.();
  }
}
