import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

type Event = Record<string, unknown>;

const fixturePath = join(import.meta.dirname, 'fixtures', 'cluster.ts');

function startCluster(env: Record<string, string>) {
  const events: Event[] = [];
  const waiters: { predicate: (events: Event[]) => boolean, resolve: () => void }[] = [];
  let buffer = '';

  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', fixturePath], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    lines.filter(Boolean).forEach(line => events.push(JSON.parse(line)));
    waiters.filter(waiter => waiter.predicate(events)).forEach(waiter => waiter.resolve());
  });

  function waitFor(predicate: (events: Event[]) => boolean) {
    if (predicate(events)) return Promise.resolve();

    return new Promise<void>(resolve => waiters.push({ predicate, resolve }));
  }

  return { child, events, waitFor };
}

function countEvents(events: Event[], event: string) {
  return events.filter(item => item.event === event).length;
}

describe('createCluster with real processes', () => {
  let child: ChildProcess | undefined;
  let tempDirectory: string | undefined;

  afterEach(() => {
    if (child?.exitCode === null) child.kill('SIGKILL');
    if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });

    child = undefined;
    tempDirectory = undefined;
  });

  it('forks indexed workers and shuts them down gracefully on SIGTERM', async () => {
    const cluster = startCluster({ NUM_WORKERS: '2' });
    child = cluster.child;

    await cluster.waitFor(events => countEvents(events, 'ready') === 2);

    child.kill('SIGTERM');
    const [exitCode] = await once(child, 'exit');

    expect(exitCode).toBe(0);
    expect(cluster.events.filter(item => item.event === 'started').map(item => item.index).sort()).toEqual(['0', '1']);
    expect(cluster.events.filter(item => item.event === 'worker-shutdown').map(item => item.index).sort()).toEqual(['0', '1']);
    expect(cluster.events.at(-1)).toEqual({ event: 'primary-shutdown' });
  }, 20_000);

  it('respawns an exited worker with the same index', async () => {
    tempDirectory = mkdtempSync(join(tmpdir(), 'cluster-supervisor-'));

    const cluster = startCluster({ NUM_WORKERS: '2', CRASH_MARKER: join(tempDirectory, 'crashed') });
    child = cluster.child;

    await cluster.waitFor(events => countEvents(events, 'ready') === 2);

    child.kill('SIGTERM');
    const [exitCode] = await once(child, 'exit');

    expect(exitCode).toBe(0);
    expect(cluster.events.filter(item => item.event === 'exit')).toEqual([{ event: 'exit', code: 1 }]);
    expect(cluster.events.filter(item => item.event === 'started').map(item => item.index).sort()).toEqual(['0', '0', '1']);
    expect(cluster.events.filter(item => item.event === 'worker-shutdown').map(item => item.index).sort()).toEqual(['0', '1']);
  }, 20_000);
});
