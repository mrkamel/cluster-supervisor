import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Worker } from 'node:cluster';
import { createCluster } from '../src/index.ts';

type AnyFunction = (...args: any[]) => any;

const mockCluster = vi.hoisted(() => ({
  isPrimary: false,
  isWorker: false,
  fork: undefined as unknown as ReturnType<typeof vi.fn>,
  on: undefined as unknown as ReturnType<typeof vi.fn>,
  worker: undefined as Worker | undefined,
}));

vi.mock('node:cluster', () => ({ default: mockCluster }));

function createMockWorker({ id }: { id: number }): Worker {
  return { id, send: vi.fn(), kill: vi.fn() } as unknown as Worker;
}

function createLogger() {
  return { info: vi.fn(), error: vi.fn() };
}

describe('createCluster', () => {
  const originalSend = process.send;
  let listeners: { [key: string]: AnyFunction[] } = {};
  let logger = createLogger();

  beforeEach(() => {
    listeners = {};
    logger = createLogger();

    process.send = vi.fn();

    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    vi.spyOn(process, 'on').mockImplementation(((event: string, callback: AnyFunction) => {
      listeners[event] ||= [];
      listeners[event].push(callback);

      return process;
    }) as never);

    Object.assign(mockCluster, {
      isPrimary: false,
      isWorker: false,
      fork: vi.fn(),
      on: vi.fn(),
      worker: undefined,
    });
  });

  afterEach(() => {
    process.send = originalSend;
    vi.restoreAllMocks();
  });

  describe('primary process', () => {
    beforeEach(() => {
      mockCluster.isPrimary = true;
      mockCluster.isWorker = false;
    });

    it('forks the correct number of workers', async () => {
      const worker1 = createMockWorker({ id: 1 });
      const worker2 = createMockWorker({ id: 2 });

      mockCluster.fork.mockReturnValueOnce(worker1).mockReturnValueOnce(worker2);

      await createCluster({
        numWorkers: 2,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(mockCluster.fork).toHaveBeenCalledTimes(2);
    });

    it('forks workers with WORKER_INDEX env', async () => {
      const worker1 = createMockWorker({ id: 1 });
      const worker2 = createMockWorker({ id: 2 });

      mockCluster.fork.mockReturnValueOnce(worker1).mockReturnValueOnce(worker2);

      await createCluster({
        numWorkers: 2,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(mockCluster.fork).toHaveBeenNthCalledWith(1, { WORKER_INDEX: '0' });
      expect(mockCluster.fork).toHaveBeenNthCalledWith(2, { WORKER_INDEX: '1' });
    });

    it('handles worker ready messages', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const onWorkerReady = vi.fn();

      let messageHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event !== 'message') return;

        messageHandler = handler;
      });

      await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onWorkerReady }),
        worker: vi.fn().mockResolvedValue({}),
      });

      await messageHandler(worker, JSON.stringify({ type: 'ready' }));

      expect(logger.info).toHaveBeenCalledWith({ message: 'Worker #1 is ready' });
      expect(onWorkerReady).toHaveBeenCalledWith(worker);
    });

    it('handles custom worker messages', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const onMessage = vi.fn();
      let messageHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event !== 'message') return;

        messageHandler = handler;
      });

      await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onMessage }),
        worker: vi.fn().mockResolvedValue({}),
      });

      const customMessage = { type: 'custom', data: 'test' };
      await messageHandler(worker, JSON.stringify(customMessage));

      expect(onMessage).toHaveBeenCalledWith(worker, customMessage);
    });

    it('logs unparseable worker messages', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const onMessage = vi.fn();
      let messageHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event !== 'message') return;

        messageHandler = handler;
      });

      await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onMessage }),
        worker: vi.fn().mockResolvedValue({}),
      });

      await messageHandler(worker, 'invalid');

      expect(logger.error).toHaveBeenCalledWith({ message: 'Failed to parse message from worker', error: expect.any(SyntaxError), rawMessage: 'invalid' });
      expect(onMessage).not.toHaveBeenCalled();
    });

    it('handles worker exit and replaces worker when not stopping', async () => {
      const worker1 = createMockWorker({ id: 1 });
      const worker2 = createMockWorker({ id: 2 });
      mockCluster.fork.mockReturnValueOnce(worker1).mockReturnValueOnce(worker2);

      const onWorkerExit = vi.fn();

      let exitHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event !== 'exit') return;

        exitHandler = handler;
      });

      await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onWorkerExit }),
        worker: vi.fn().mockResolvedValue({}),
      });

      await exitHandler(worker1, 1, 'SIGTERM');

      expect(logger.info).toHaveBeenCalledWith({ message: 'Worker #1 exited with code 1 and signal SIGTERM' });
      expect(onWorkerExit).toHaveBeenCalledWith(worker1, 1, 'SIGTERM');
      expect(mockCluster.fork).toHaveBeenCalledTimes(2);
    });

    it('preserves WORKER_INDEX when replacing exited worker', async () => {
      const worker1 = createMockWorker({ id: 1 });
      const worker2 = createMockWorker({ id: 2 });
      mockCluster.fork.mockReturnValueOnce(worker1).mockReturnValueOnce(worker2);

      let exitHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event !== 'exit') return;

        exitHandler = handler;
      });

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      await exitHandler(worker1, 1, 'SIGTERM');

      expect(mockCluster.fork).toHaveBeenNthCalledWith(1, { WORKER_INDEX: '0' });
      expect(mockCluster.fork).toHaveBeenNthCalledWith(2, { WORKER_INDEX: '0' });
    });

    it('does not replace worker when stopping', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const onShutdown = vi.fn();

      let exitHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event === 'exit') exitHandler = handler;
      });

      const result = await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onShutdown }),
        worker: vi.fn().mockResolvedValue({}),
      });

      await result?.shutdown();
      await exitHandler(worker, 0, null);

      expect(logger.info).toHaveBeenCalledWith({ message: 'All workers have exited' });
      expect(onShutdown).toHaveBeenCalled();
      expect(mockCluster.fork).toHaveBeenCalledTimes(1);
      expect(process.exit).toHaveBeenCalledWith(0);
    });

    it('returns shutdown function', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const result = await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(result).toEqual({ shutdown: expect.any(Function) });
    });

    it('sends shutdown message to workers on shutdown', async () => {
      const worker1 = createMockWorker({ id: 1 });
      const worker2 = createMockWorker({ id: 2 });
      mockCluster.fork.mockReturnValueOnce(worker1).mockReturnValueOnce(worker2);

      const result = await createCluster({
        numWorkers: 2,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      await result?.shutdown();

      expect(logger.info).toHaveBeenCalledWith({ message: 'Stopping workers gracefully' });
      expect(worker1.send).toHaveBeenCalledWith(JSON.stringify({ type: 'shutdown' }));
      expect(worker2.send).toHaveBeenCalledWith(JSON.stringify({ type: 'shutdown' }));
    });

    it('sends shutdown message to ready workers when stopping', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      let messageHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event !== 'message') return;

        messageHandler = handler;
      });

      const result = await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      await result?.shutdown();
      await messageHandler(worker, JSON.stringify({ type: 'ready' }));

      expect(worker.send).toHaveBeenCalledWith(JSON.stringify({ type: 'shutdown' }));
    });

    it('calls onBeforeShutdown before it sends the shutdown message to the workers', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const onBeforeShutdown = vi.fn(async () => {
        expect(worker.send).not.toHaveBeenCalled();
      });

      const result = await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onBeforeShutdown }),
        worker: vi.fn().mockResolvedValue({}),
      });

      await result?.shutdown();

      expect(onBeforeShutdown).toHaveBeenCalledTimes(1);
      expect(worker.send).toHaveBeenCalledWith(JSON.stringify({ type: 'shutdown' }));
    });

    it('ignores a second shutdown', async () => {
      const worker = createMockWorker({ id: 1 });
      mockCluster.fork.mockReturnValue(worker);

      const onBeforeShutdown = vi.fn();

      const result = await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({ onBeforeShutdown }),
        worker: vi.fn().mockResolvedValue({}),
      });

      await result?.shutdown();
      await result?.shutdown();

      expect(onBeforeShutdown).toHaveBeenCalledTimes(1);
      expect(worker.send).toHaveBeenCalledTimes(1);
    });

    it('registers process signal handlers', async () => {
      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(process.on).toHaveBeenCalledWith('SIGINT', expect.any(Function));
      expect(process.on).toHaveBeenCalledWith('SIGTERM', expect.any(Function));
    });
  });

  describe('worker process', () => {
    beforeEach(() => {
      mockCluster.isPrimary = false;
      mockCluster.isWorker = true;
      mockCluster.worker = createMockWorker({ id: 1 });
    });

    it('sends ready message on startup', async () => {
      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(process.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ready' }));
    });

    it('calls worker work function', async () => {
      const work = vi.fn();

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({ work }),
      });

      expect(work).toHaveBeenCalled();
    });

    it('handles shutdown messages', async () => {
      const onShutdown = vi.fn();

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({ onShutdown }),
      });

      await listeners['message']![0]!(JSON.stringify({ type: 'shutdown' }));

      expect(logger.info).toHaveBeenCalledWith({ message: 'Worker #1 is shutting down' });
      expect(onShutdown).toHaveBeenCalled();
      expect(process.exit).toHaveBeenCalledWith(0);
    });

    it('handles custom messages', async () => {
      const onMessage = vi.fn();

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({ onMessage }),
      });

      const customMessage = { type: 'custom', data: 'test' };
      await listeners['message']![0]!(JSON.stringify(customMessage));

      expect(onMessage).toHaveBeenCalledWith(customMessage);
    });

    it('logs unparseable messages from primary', async () => {
      const onMessage = vi.fn();

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({ onMessage }),
      });

      await listeners['message']![0]!('invalid');

      expect(logger.error).toHaveBeenCalledWith({ message: 'Failed to parse message from primary', error: expect.any(SyntaxError), rawMessage: 'invalid' });
      expect(onMessage).not.toHaveBeenCalled();
    });

    it('prevents duplicate shutdown calls', async () => {
      const onShutdown = vi.fn();

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({ onShutdown }),
      });

      await listeners['message']![0]!(JSON.stringify({ type: 'shutdown' }));
      await listeners['message']![0]!(JSON.stringify({ type: 'shutdown' }));

      expect(onShutdown).toHaveBeenCalledTimes(1);
      expect(process.exit).toHaveBeenCalledTimes(1);
    });

    it('registers process signal handlers', async () => {
      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(process.on).toHaveBeenCalledWith('SIGINT', expect.any(Function));
      expect(process.on).toHaveBeenCalledWith('SIGTERM', expect.any(Function));
    });
  });

  describe('optional parameters', () => {
    it('works without primary function', async () => {
      mockCluster.isPrimary = true;

      const result = await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(result).toEqual({ shutdown: expect.any(Function) });
    });

    it('works without optional worker callbacks', async () => {
      mockCluster.isWorker = true;
      mockCluster.worker = createMockWorker({ id: 1 });

      await createCluster({
        numWorkers: 1,
        logger,
        primary: vi.fn().mockResolvedValue({}),
        worker: vi.fn().mockResolvedValue({}),
      });

      expect(process.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ready' }));
    });

    it('works without optional primary callbacks', async () => {
      const worker = createMockWorker({ id: 1 });

      mockCluster.isPrimary = true;
      mockCluster.fork.mockReturnValue(worker);

      let messageHandler: AnyFunction = () => {};

      mockCluster.on.mockImplementation((event: string, handler: AnyFunction) => {
        if (event === 'message') messageHandler = handler;
      });

      await createCluster({
        numWorkers: 1,
        logger,
        worker: vi.fn().mockResolvedValue({}),
      });

      await messageHandler(worker, JSON.stringify({ type: 'ready' }));

      expect(logger.info).toHaveBeenCalledWith({ message: 'Worker #1 is ready' });
    });

    it('logs to the console without a logger', async () => {
      const consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {});

      mockCluster.isPrimary = true;
      mockCluster.fork.mockReturnValue(createMockWorker({ id: 1 }));

      const result = await createCluster({
        numWorkers: 1,
        worker: vi.fn().mockResolvedValue({}),
      });

      await result?.shutdown();

      expect(consoleInfo).toHaveBeenCalledWith({ message: 'Stopping workers gracefully' });
    });
  });
});
