import { EventEmitter } from 'node:events';
import workerThreadsModule from 'node:worker_threads';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Client } from '../src/client';
import type { WatcherPayload } from '../src/common';
import { GatewayDispatchEvents } from '../src/types';

// The default import is the same exports object that Client.execute() loads with require.
const workerThreads = workerThreadsModule as unknown as {
	parentPort: unknown;
	workerData: unknown;
};

describe('watcher client', () => {
	const { parentPort, workerData } = workerThreads;

	afterEach(() => {
		workerThreads.parentPort = parentPort;
		workerThreads.workerData = workerData;
		vi.restoreAllMocks();
	});

	test('a rejected payload handler from the watcher is logged instead of crashing the process', async () => {
		const port = new EventEmitter();
		workerThreads.parentPort = port;
		workerThreads.workerData = { __USING_WATCHER__: true };
		const failure = new Error('onDispatch failed');
		const client = new Client({ getRC: async () => ({ locations: {} }), plugins: [] } as never);
		const spawnShards = vi.fn();
		client.gateway = { options: { handlePayload: () => Promise.reject(failure) }, spawnShards } as never;
		const logError = vi.spyOn(client.logger, 'error').mockImplementation(() => undefined);
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		try {
			await (client as unknown as { execute(): Promise<void> }).execute();
			expect(spawnShards).not.toHaveBeenCalled();

			port.emit('message', {
				type: 'PAYLOAD',
				shardId: 0,
				payload: { op: 0, s: 1, t: GatewayDispatchEvents.MessageCreate, d: {} },
			} as WatcherPayload);
			await new Promise(resolve => setImmediate(resolve));

			expect(logError).toHaveBeenCalledWith(`Failed to handle ${GatewayDispatchEvents.MessageCreate}`, failure);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off('unhandledRejection', unhandled);
			port.removeAllListeners();
		}
	});
});
