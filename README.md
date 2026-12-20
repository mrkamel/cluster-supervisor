# cluster-supervisor

Supervises `node:cluster` workers:

- Forks `numWorkers` workers, each with a stable `WORKER_INDEX` env var (`0` … `numWorkers - 1`)
- Respawns an exited worker with the same `WORKER_INDEX`
- Graceful shutdown on `SIGINT`/`SIGTERM`: waits for every worker's `onShutdown` to finish, no kill timeout
- Lifecycle hooks in the primary and the workers

ESM only. Works with `require()` on Node >= 22.12.

## Install

```sh
pnpm add cluster-supervisor
```

## Usage

```ts
import { createCluster } from 'cluster-supervisor';

await createCluster({
  numWorkers: 3,
  primary: async () => {
    const healthcheckServer = await startHealthcheckServer();

    return {
      onWorkerExit: async (worker, code) => {
        if (code !== 0) process.exit(1);
      },
      onShutdown: async () => {
        await healthcheckServer.stop();
      },
    };
  },
  worker: async () => {
    let running = true;

    return {
      work: async () => {
        while (running) await processNextJob();
      },
      onShutdown: async () => {
        running = false;
      },
    };
  },
});
```

`createCluster` runs `primary` in the primary process and `worker` in each worker. In the primary it
returns `{ shutdown }`, which triggers the same graceful shutdown as `SIGTERM`.

## Options

- `numWorkers` — number of workers to fork
- `logger` — optional `{ info, error }`, each called with `{ message, ...fields }`. Defaults to `console`
- `primary` — optional, returns primary hooks:
  - `onWorkerReady(worker)` — worker finished its `worker()` setup
  - `onMessage(worker, message)` — custom message sent by a worker
  - `onWorkerExit(worker, code, signal)` — worker exited outside of shutdown; called before respawning it
  - `onBeforeShutdown()` — shutdown requested; awaited before the workers get the shutdown message
  - `onShutdown()` — all workers exited after a shutdown; the primary exits with code `0` afterwards
- `worker` — returns worker hooks:
  - `work()` — the worker's main loop
  - `onMessage(message)` — custom message sent by the primary
  - `onShutdown()` — shutdown requested; the worker exits with code `0` once it resolves

## Shutdown

1. `SIGINT`/`SIGTERM` (or `shutdown()`) in the primary runs `onBeforeShutdown`, then sends a shutdown message to every worker.
   Further calls are ignored
2. Each worker runs `onShutdown` and exits
3. Workers that become ready during shutdown are told to shut down too; exited workers are not respawned
4. Once all workers exited, the primary runs `onShutdown` and exits with code `0`

There is no kill timeout because it's assumed that a process supervisor (Docker, Kubernetes, systemd)
sends `SIGKILL` after its grace period.

## Messages

Messages are JSON strings. `{ type: 'ready' }` and `{ type: 'shutdown' }` are reserved.

```ts
worker.send(JSON.stringify({ type: 'reload-config' }));
process.send?.(JSON.stringify({ type: 'progress', done: 10 }));
```
