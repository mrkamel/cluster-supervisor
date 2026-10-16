import { existsSync, writeFileSync } from 'node:fs';
import { createCluster } from '../../src/index.ts';

function emit(event: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

const logger = { info: () => {}, error: emit };

await createCluster({
  numWorkers: Number(process.env.NUM_WORKERS),
  logger,
  primary: async () => ({
    onWorkerReady: async (worker) => emit({ event: 'ready', id: worker.id }),
    onWorkerExit: async (_worker, code) => emit({ event: 'exit', code }),
    onShutdown: async () => emit({ event: 'primary-shutdown' }),
  }),
  worker: async () => {
    const index = process.env.WORKER_INDEX;
    const { promise: stopPromise, resolve: resolveStopPromise } = Promise.withResolvers();

    emit({ event: 'started', index });

    if (index === '0' && process.env.CRASH_MARKER && !existsSync(process.env.CRASH_MARKER)) {
      writeFileSync(process.env.CRASH_MARKER, '');
      process.exit(1);
    }

    return {
      work: async () => {
        await stopPromise;
      },
      onShutdown: async () => {
        resolveStopPromise(true);
        emit({ event: 'worker-shutdown', index });
      },
    };
  },
});
