import { fork } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { MessageChannel, type Worker } from 'node:worker_threads';
import { assert, describe, expect, test, vi } from 'vitest';
import { ApiHandler } from '../lib/api';
import { type Adapter, MemoryAdapter, WorkerAdapter } from '../lib/cache';
import { BaseClient } from '../lib/client/base';
import { WorkerClient, type WorkerClientOptions } from '../lib/client/workerclient';
import { Logger, SeyfertError } from '../lib/common';
import { PresenceUpdateStatus } from '../lib/types';
import { serializeWorkerError } from '../lib/websocket/discord/worker-errors';
import { WorkerManager } from '../lib/websocket/discord/workermanager';
import { ConnectQueue } from '../lib/websocket/structures/timeout';

function cacheBridge(backend: Adapter) {
	const manager = new WorkerManager({
		mode: 'custom',
		token: 'token',
		intents: 0,
		info: gatewayInfo(),
		heartbeaterInterval: 0,
		adapter: {
			spawn() {},
			postMessage: (_workerId, message) => client.handleManagerMessages(JSON.parse(JSON.stringify(message))),
		},
	});
	manager.set(0, {});
	manager.setCache(backend);
	const adapter = new WorkerAdapter({ workerId: 0 } as WorkerAdapter['workerData']);
	const client = new WorkerClient();
	client.setServices({ cache: { adapter, trackMemberCount: true } });
	const requests: string[] = [];
	adapter.postMessage = message => {
		requests.push(message.method);
		return manager.handleWorkerMessage(JSON.parse(JSON.stringify(message)));
	};

	return { adapter, client, requests };
}

describe('WorkerManager', () => {
	test('an in-flight increment retains guild order past the normal cache RPC timeout', async () => {
		vi.useFakeTimers();
		const memory = new MemoryAdapter();
		memory.set('guild.guild-1', { member_count: 10 }, ['guild', 'guild-1']);
		let release!: () => void;
		let entered!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const started = new Promise<void>(resolve => {
			entered = resolve;
		});
		const delayed = new Proxy(memory, {
			get(target, key) {
				if (key === 'increment')
					return async (...args: Parameters<MemoryAdapter<unknown>['increment']>) => {
						entered();
						await gate;
						return target.increment(...args);
					};
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});
		const { adapter, client } = cacheBridge(delayed);
		let removal: Promise<unknown> | undefined;
		let snapshot: Promise<unknown> | undefined;
		let failure: unknown;
		try {
			await adapter.start();
			removal = client.cache
				.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { guild_id: 'guild-1', user: { id: 'user-1' } } } as never)
				.catch(error => {
					failure = error;
				});
			await started;
			snapshot = client.cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 20 } } as never);
			await vi.advanceTimersByTimeAsync(60_001);
			expect(failure).toBeUndefined();
			expect(memory.get('guild.guild-1')).toEqual({ member_count: 10 });
			expect(adapter.promises.size).toBe(1);
			release();
			await Promise.all([removal, snapshot]);
			expect(memory.get('guild.guild-1')).toMatchObject({ member_count: 20 });
			expect(adapter.promises.size).toBe(0);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			release();
			await Promise.allSettled([removal, snapshot]);
			for (const pending of adapter.promises.values()) clearTimeout(pending.timeout);
			adapter.promises.clear();
			vi.useRealTimers();
		}
	});

	test('negotiates atomic increments once and forwards results and errors through JSON IPC', async () => {
		vi.useFakeTimers();
		const backend = new MemoryAdapter();
		backend.set('guild.guild-1', { member_count: 10, name: 'preserved' }, ['guild', 'guild-1']);
		const { adapter, requests } = cacheBridge(backend);
		try {
			expect(adapter.increment).toBeUndefined();
			await adapter.start();
			expect(adapter.increment).toBeTypeOf('function');
			await expect(adapter.increment!('guild.guild-1', 'member_count', -1, { min: 0 })).resolves.toBe(9);
			await expect(adapter.increment!('guild.missing', 'member_count', 1)).resolves.toBeUndefined();
			await Promise.all(Array.from({ length: 4 }, () => adapter.increment!('guild.guild-1', 'member_count', 1)));
			expect(backend.get('guild.guild-1')).toEqual({ member_count: 13, name: 'preserved' });
			const failing = vi.spyOn(backend, 'increment').mockImplementationOnce(() => {
				throw new Error('backend unavailable');
			});
			try {
				await expect(adapter.increment!('guild.guild-1', 'member_count', 1)).rejects.toThrow('backend unavailable');
				expect(failing).toHaveBeenCalledOnce();
			} finally {
				failing.mockRestore();
			}
			expect(requests.filter(method => method === 'capabilities')).toHaveLength(1);
			expect(requests.every(method => method === 'capabilities' || method === 'increment')).toBe(true);
			expect(adapter.promises.size).toBe(0);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			for (const pending of adapter.promises.values()) clearTimeout(pending.timeout);
			adapter.promises.clear();
			vi.useRealTimers();
		}
	});

	test('worker counters use the negotiated atomic capability or queued fallback', async () => {
		for (const atomic of [true, false]) {
			const memory = new MemoryAdapter();
			const legacy = new Proxy(memory, {
				get(target, key) {
					if (key === 'increment' && !atomic) return undefined;
					const value = Reflect.get(target, key);
					return typeof value === 'function' ? value.bind(target) : value;
				},
			});
			memory.set('guild.guild-1', { member_count: 10 }, ['guild', 'guild-1']);
			const { adapter, client, requests } = cacheBridge(legacy);
			try {
				await adapter.start();
				expect(typeof adapter.increment).toBe(atomic ? 'function' : 'undefined');
				await Promise.all(
					Array.from({ length: 3 }, () =>
						client.cache.onPacket({
							t: 'GUILD_MEMBER_REMOVE',
							d: { guild_id: 'guild-1', user: { id: 'user-1' } },
						} as never),
					),
				);
				expect(memory.get('guild.guild-1')).toEqual({ member_count: 7 });
				if (atomic) {
					expect(requests.filter(method => method === 'increment')).toHaveLength(3);
					expect(requests).not.toContain('get');
					expect(requests).not.toContain('bulkPatch');
				} else {
					expect(requests).not.toContain('increment');
					expect(requests).toContain('get');
					expect(requests).toContain('bulkPatch');
				}
				expect(adapter.promises.size).toBe(0);
			} finally {
				for (const pending of adapter.promises.values()) clearTimeout(pending.timeout);
				adapter.promises.clear();
			}
		}
	});

	test('waits for custom adapter spawn before registering its heartbeat', async () => {
		let releaseSpawn!: () => void;
		const spawn = vi.fn(
			() =>
				new Promise<void>(resolve => {
					releaseSpawn = resolve;
				}),
		);
		const manager = new WorkerManager({
			mode: 'custom',
			token: 'token',
			intents: 0,
			info: gatewayInfo(),
			heartbeaterInterval: 0,
			adapter: { postMessage() {}, spawn },
		});
		const register = vi.spyOn(manager.heartbeater, 'register');
		manager.prepareWorkers([[0]]);
		const creation = manager.workerQueue.shift()!();

		await Promise.resolve();
		expect(register).not.toHaveBeenCalled();
		releaseSpawn();
		await expect(creation).resolves.toBeUndefined();
		expect(register).toHaveBeenCalledWith(0, expect.any(Function));
		expect(manager.get(0)).toEqual({ ready: false });
	});

	test('thread workers inherit and overlay environment variables', async () => {
		const previousConfiguredValue = process.env.SEYFERT_WORKER_ENV_CONFIGURED_TEST;
		const previousValue = process.env.SEYFERT_WORKER_ENV_TEST;
		let worker: Worker | undefined;

		try {
			process.env.SEYFERT_WORKER_ENV_CONFIGURED_TEST = 'from-parent';
			process.env.SEYFERT_WORKER_ENV_TEST = 'available';
			const path = resolve('tests/fixtures/workermanager-env.mjs');
			const info = gatewayInfo();
			const manager = new WorkerManager({
				mode: 'threads',
				path,
				token: 'token',
				intents: 0,
				info,
				workerEnv: {
					SEYFERT_WORKER_ENV_CONFIGURED_TEST: 'configured',
					SEYFERT_SPAWNING: 'overridden',
				},
			});
			let resolveMessage!: (message: unknown) => void;
			let rejectMessage!: (error: Error) => void;
			const message = new Promise<unknown>((resolve, reject) => {
				resolveMessage = resolve;
				rejectMessage = reject;
			});
			manager.handleWorkerMessage = async workerMessage => {
				resolveMessage(workerMessage);
			};
			worker = manager.createWorker({
				intents: 0,
				token: 'token',
				path,
				shards: [0],
				totalShards: 1,
				totalWorkers: 1,
				mode: 'threads',
				workerId: 0,
				debug: false,
				workerProxy: false,
				info,
				compress: false,
				resharding: false,
			});
			worker.once('error', rejectMessage);
			worker.once('exit', code =>
				rejectMessage(new Error(`Worker exited with code ${code} before reporting its environment.`)),
			);

			await expect(message).resolves.toEqual({
				configured: 'configured',
				inherited: 'available',
				spawning: 'true',
			});
		} finally {
			await worker?.terminate();
			if (previousConfiguredValue === undefined) delete process.env.SEYFERT_WORKER_ENV_CONFIGURED_TEST;
			else process.env.SEYFERT_WORKER_ENV_CONFIGURED_TEST = previousConfiguredValue;
			if (previousValue === undefined) delete process.env.SEYFERT_WORKER_ENV_TEST;
			else process.env.SEYFERT_WORKER_ENV_TEST = previousValue;
		}
	});

	test('rejects unavailable workers, cluster IPC send errors, and worker-thread clone errors', async () => {
		const transportError = new Error('IPC callback failed');
		const clusterManager = new WorkerManager({
			mode: 'clusters',
			path: 'worker.js',
			token: 'token',
			intents: 0,
			info: gatewayInfo(),
		});
		await expect(clusterManager.postMessage(4, { type: 'HEARTBEAT' })).rejects.toMatchObject({
			code: 'WORKER_NOT_FOUND',
			metadata: { workerId: 4 },
		});

		const send = vi.fn();
		clusterManager.set(4, { isConnected: () => false, send } as never);
		await expect(clusterManager.postMessage(4, { type: 'HEARTBEAT' })).rejects.toMatchObject({
			code: 'INTERNAL_ERROR',
			metadata: expect.objectContaining({ workerId: 4, mode: 'clusters' }),
		});
		expect(send).not.toHaveBeenCalled();

		clusterManager.set(0, {
			isConnected: () => true,
			send(_message: unknown, callback: (error: Error | null) => void) {
				callback(transportError);
			},
		} as never);
		await expect(clusterManager.getWorkerInfo(0)).rejects.toBe(transportError);
		expect(clusterManager.promises).toHaveLength(0);

		const { port1, port2 } = new MessageChannel();
		const threadManager = new WorkerManager({
			mode: 'threads',
			path: 'worker.js',
			token: 'token',
			intents: 0,
			info: gatewayInfo(),
		});
		threadManager.set(0, port1 as never);
		try {
			await expect(
				threadManager.postMessage(0, { type: 'EVAL_RESPONSE', nonce: 'clone-error', response: () => undefined }),
			).rejects.toMatchObject({ name: 'DataCloneError' });
		} finally {
			port1.close();
			port2.close();
		}
	});

	test('accepts synchronous reshard queue callbacks', async () => {
		const callback = vi.fn();
		const manager = new WorkerManager({
			mode: 'custom',
			token: 'token',
			intents: 0,
			info: gatewayInfo(),
			adapter: { postMessage() {}, spawn() {} },
		});
		manager.set(0, {});
		manager.reshardingWorkerQueue.push(callback);

		await expect(
			manager.handleWorkerMessage({ type: 'WORKER_READY_RESHARDING', workerId: 0 }),
		).resolves.toBeUndefined();
		expect(callback).toHaveBeenCalledOnce();
	});

	test('registers cross-worker responses before the worker transport finishes sending', async () => {
		let client!: WorkerClient;
		let transportReceiver: unknown;
		client = new WorkerClient({
			async postMessage(this: unknown, message) {
				transportReceiver = this;
				if (typeof message !== 'object' || message === null || !('nonce' in message)) return;
				await client.handleManagerMessages({
					type: 'EVAL_RESPONSE',
					nonce: message.nonce as string,
					response: 'done',
				});
			},
		});
		const previousWorkerData = client.workerData;
		client.setWorkerData({ workerId: 0, totalWorkers: 2 } as WorkerClient['workerData']);

		const response = client.tellWorker(1, () => 'done', {});
		try {
			expect(client.promises).toHaveLength(0);
			await expect(response).resolves.toBe('done');
			expect(transportReceiver).toBe(client);
		} finally {
			for (const pending of client.promises.values()) clearTimeout(pending.timeout);
			client.promises.clear();
			client.setWorkerData(previousWorkerData);
		}
	});

	test('preserves binary REST responses through JSON worker IPC', async () => {
		const bytes = new Uint8Array([137, 80, 78, 71, 0, 255]);
		const manager = new WorkerManager({ mode: 'clusters', path: '', heartbeaterInterval: 0 });
		manager.rest = { request: async () => bytes.buffer } as unknown as WorkerManager['rest'];
		let wireMessage: unknown;
		manager.set(0, {
			isConnected: () => true,
			send(message: unknown, callback: (error: Error | null) => void) {
				wireMessage = JSON.parse(JSON.stringify(message));
				callback(null);
			},
		} as never);

		await manager.handleWorkerMessage({
			type: 'WORKER_API_REQUEST',
			workerId: 0,
			nonce: 'binary-response',
			method: 'GET',
			url: '/guilds/1/widget.png',
			requestOptions: {},
		});

		const client = Object.create(WorkerClient.prototype) as WorkerClient;
		const response = new Promise<ArrayBuffer>((resolve, reject) => {
			client.rest = {
				workerPromises: new Map([['binary-response', { resolve, reject }]]),
			} as WorkerClient['rest'];
		});
		await client.handleManagerMessages(wireMessage as never);

		expect([...new Uint8Array(await response)]).toEqual([...bytes]);
	});

	test('returns cache adapter failures to the requesting worker', async () => {
		const sharedMetadata = { value: 42 };
		const metadata = JSON.parse('{"__proto__":{"scope":"metadata"}}') as Record<string, unknown>;
		metadata.value = 1n;
		metadata.first = sharedMetadata;
		metadata.second = sharedMetadata;
		metadata.self = metadata;
		const cause = JSON.parse(
			'{"name":"payload","message":"detail","extra":42,"__proto__":{"scope":"cause"}}',
		) as Record<string, unknown>;
		cause.nested = new Error('root cause', { cause: 2n });
		let wireMessage: unknown;
		const manager = new WorkerManager({
			mode: 'custom',
			heartbeaterInterval: 0,
			adapter: {
				spawn() {},
				postMessage(_workerId, message) {
					wireMessage = JSON.parse(JSON.stringify(message));
				},
			},
		});
		manager.set(0, {});
		manager.cacheAdapter = {
			set() {
				throw new SeyfertError('CUSTOM_CACHE_ERROR', {
					metadata,
					cause,
				});
			},
		} as unknown as WorkerManager['cacheAdapter'];

		const adapter = Object.create(WorkerAdapter.prototype) as WorkerAdapter;
		adapter.workerData = { workerId: 0 } as WorkerAdapter['workerData'];
		adapter.promises = new Map();
		let request: unknown;
		adapter.postMessage = message => {
			request = message;
		};
		const pending = adapter.set('user.user-1', { id: 'user-1' }, ['user', 'user-1']);
		const rejected = pending.then(
			() => undefined,
			error => error,
		);

		await manager.handleWorkerMessage(request as never);

		const client = Object.create(WorkerClient.prototype) as WorkerClient;
		Object.defineProperty(client, 'cache', { value: { adapter } });
		await client.handleManagerMessages(wireMessage as never);
		const error = await rejected;
		expect(error).toMatchObject({
			name: 'SeyfertError',
			code: 'CUSTOM_CACHE_ERROR',
			metadata: {
				value: '1',
				first: { value: 42 },
				second: { value: 42 },
				self: '[Circular]',
			},
			cause: {
				name: 'payload',
				message: 'detail',
				extra: 42,
				nested: { message: 'root cause', cause: '2' },
			},
		});
		assert.equal(Object.hasOwn(error.metadata, '__proto__'), true);
		assert.deepEqual(error.metadata.__proto__, { scope: 'metadata' });
		assert.equal(Object.hasOwn(error.cause, '__proto__'), true);
		assert.deepEqual(error.cause.__proto__, { scope: 'cause' });
		assert.equal(adapter.promises.size, 0);
	});

	test('handles synchronous cache responses and cleans up pending requests on transport failure', async () => {
		vi.useFakeTimers();
		try {
			const syncAdapter = Object.create(WorkerAdapter.prototype) as WorkerAdapter;
			syncAdapter.workerData = { workerId: 0 } as WorkerAdapter['workerData'];
			syncAdapter.promises = new Map();
			const client = Object.create(WorkerClient.prototype) as WorkerClient;
			Object.defineProperty(client, 'cache', { value: { adapter: syncAdapter } });
			syncAdapter.postMessage = request => {
				void client.handleManagerMessages({
					type: 'CACHE_RESULT',
					nonce: request.nonce,
					error: { type: 'error', name: 'Error', message: 'synchronous failure' },
				});
			};

			const rejection = expect(syncAdapter.set('user.user-1', { id: 'user-1' }, ['user', 'user-1'])).rejects.toThrow(
				'synchronous failure',
			);
			assert.equal(vi.getTimerCount(), 0);
			await rejection;
			assert.equal(syncAdapter.promises.size, 0);

			for (const mode of ['sync', 'async'] as const) {
				const adapter = Object.create(WorkerAdapter.prototype) as WorkerAdapter;
				adapter.workerData = { workerId: 0 } as WorkerAdapter['workerData'];
				adapter.promises = new Map();
				const fail = () => {
					throw new Error('transport failed');
				};
				adapter.postMessage = mode === 'sync' ? fail : async () => fail();

				await expect(adapter.get('user.user-1')).rejects.toThrow('transport failed');
				assert.equal(adapter.promises.size, 0);
				assert.equal(vi.getTimerCount(), 0);
			}
		} finally {
			vi.useRealTimers();
		}
	});

	test('a failed resharding check is logged instead of crashing the process', async () => {
		vi.useFakeTimers();
		const failure = new Error('gateway bot unavailable');
		const getInfo = vi.fn().mockRejectedValue(failure);
		const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		try {
			const manager = new WorkerManager({
				mode: 'custom',
				token: 'token',
				intents: 0,
				info: gatewayInfo(),
				heartbeaterInterval: 0,
				adapter: { postMessage() {}, spawn() {} },
				resharding: { getInfo, interval: 1_000, percentage: 80 },
			});

			await manager.startResharding();
			await vi.advanceTimersByTimeAsync(1_000);
			await new Promise(resolve => process.nextTick(resolve));

			expect(getInfo).toHaveBeenCalledOnce();
			expect(logError).toHaveBeenCalledWith('Resharding check failed', failure);
			expect(unhandled).not.toHaveBeenCalled();
			// A failure must not switch on the debug logger the user left disabled.
			expect(manager.debugger).toBeUndefined();
		} finally {
			process.off('unhandledRejection', unhandled);
			logError.mockRestore();
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});

	test('a worker callback that throws rejects tellWorker over cloned and JSON IPC', async () => {
		const encodings = [structuredClone, (value: unknown) => JSON.parse(JSON.stringify(value))];
		for (const encode of encodings) {
			let client!: WorkerClient;
			const manager = new WorkerManager({
				mode: 'custom',
				token: 'token',
				intents: 0,
				info: gatewayInfo(),
				heartbeaterInterval: 0,
				adapter: {
					spawn() {},
					postMessage(_workerId, body) {
						setImmediate(() => void client.handleManagerMessages(encode(body)));
					},
				},
			});
			manager.set(0, {});
			client = new WorkerClient({
				postMessage(body) {
					setImmediate(() => void manager.handleWorkerMessage(encode(body)));
				},
			});
			try {
				client.setWorkerData(gatewayWorkerData());
				const failure = (requester: WorkerManager | WorkerClient) =>
					requester.tellWorker(
						0,
						async () => {
							throw Object.assign(new Error('callback failed'), { name: 'CallbackError' });
						},
						{},
					);
				await expect(failure(manager)).rejects.toMatchObject({ name: 'CallbackError', message: 'callback failed' });
				// Worker-to-worker requests go through the manager and keep the failure too.
				await expect(failure(client)).rejects.toMatchObject({ name: 'CallbackError', message: 'callback failed' });
				await expect(manager.tellWorker(0, (_client, vars) => vars.value, { value: 7 })).resolves.toBe(7);
				expect(manager.promises.size).toBe(0);
				expect(client.promises.size).toBe(0);
			} finally {
				client.setWorkerData(gatewayWorkerData());
			}
		}
	});

	test('tellWorker rejects at once when the target is unreachable or its result cannot be sent', async () => {
		// Settles a request, or reports it still pending once the IPC round trips are over.
		const outcome = async (request: Promise<unknown>) => {
			const ioDone = (async () => {
				for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve));
				return 'pending';
			})();
			return Promise.race([
				request.then(
					() => 'resolved',
					(error: unknown) => error,
				),
				ioDone,
			]);
		};
		// Both encodings reject the same result: a clone cannot copy its method, and JSON calls the throwing toJSON.
		const transports = [
			{ encode: structuredClone, name: 'DataCloneError' },
			{ encode: (value: unknown) => JSON.parse(JSON.stringify(value)), name: 'TypeError' },
		];
		for (const { encode, name } of transports) {
			let client!: WorkerClient;
			const managerFailures: unknown[] = [];
			const manager = new WorkerManager({
				mode: 'custom',
				token: 'token',
				intents: 0,
				info: gatewayInfo(),
				heartbeaterInterval: 0,
				adapter: {
					spawn() {},
					postMessage(_workerId, body) {
						const message = encode(body);
						setImmediate(() => void client.handleManagerMessages(message).catch(error => managerFailures.push(error)));
					},
				},
			});
			manager.set(0, {});
			// Like a thread or cluster transport, posting fails synchronously when the message cannot be encoded.
			client = new WorkerClient({
				postMessage(body) {
					const message = encode(body);
					setImmediate(() => void manager.handleWorkerMessage(message).catch(() => undefined));
				},
			});
			const unsendable = () => ({
				toJSON() {
					throw new TypeError('result is not serializable');
				},
			});
			try {
				client.setWorkerData({ ...gatewayWorkerData(), totalWorkers: 2 });
				// The manager cannot reach worker 7 and answers the requesting worker with the reason.
				const missing = await outcome(client.tellWorker(7, () => 1, {}));
				assert(SeyfertError.is(missing, 'WORKER_NOT_FOUND'), `expected WORKER_NOT_FOUND, got ${String(missing)}`);
				// The target answers with the transport error instead of leaving the requester to time out.
				expect(await outcome(manager.tellWorker(0, unsendable, {}))).toMatchObject({ name });
				expect(await outcome(client.tellWorker(0, unsendable, {}))).toMatchObject({ name });
				// tellWorkers fails as soon as one worker cannot be reached.
				expect(await outcome(client.tellWorkers(() => 1, {}))).toMatchObject({ code: 'WORKER_NOT_FOUND' });
				await expect(client.tellWorker(0, (_client, vars) => vars.value, { value: 7 })).resolves.toBe(7);
				expect(managerFailures).toEqual([]);
			} finally {
				for (const pending of [...manager.promises.values(), ...client.promises.values()])
					clearTimeout(pending.timeout);
				client.setWorkerData(gatewayWorkerData());
			}
		}
	});

	describe('proxied REST requests', () => {
		const fixture = resolve('tests/fixtures/workerproxy-rest.mjs');

		function discordApi() {
			const uploads: Record<string, number[]>[] = [];
			vi.stubGlobal(
				'fetch',
				vi.fn<typeof fetch>(async (_url, init) => {
					if (init?.method === 'GET') {
						return new Response(JSON.stringify({ message: 'Unknown Message', code: 10008 }), {
							status: 404,
							statusText: 'Not Found',
							headers: { 'content-type': 'application/json' },
						});
					}
					const files: Record<string, number[]> = {};
					for (const value of (init!.body as FormData).values()) {
						if (value instanceof File) files[value.name] = [...new Uint8Array(await value.arrayBuffer())];
					}
					uploads.push(files);
					return new Response(JSON.stringify({ id: 'message-1' }), { headers: { 'content-type': 'application/json' } });
				}),
			);
			return {
				uploads,
				rest: new ApiHandler({ token: 'header.payload.signature', domain: 'https://discord.example' }),
			};
		}

		async function expectProxiedRest(
			result: Promise<unknown>,
			exited: Promise<unknown>,
			uploads: Record<string, number[]>[],
		) {
			// Stopping the worker afterwards settles `exited` too.
			exited.catch(() => undefined);
			let timer: NodeJS.Timeout | undefined;
			const deadline = new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('The worker did not report its REST results')), 5_000);
			});
			try {
				await expect(Promise.race([result, exited, deadline])).resolves.toEqual({
					type: 'FIXTURE_RESULT',
					upload: { value: { id: 'message-1' } },
					failure: { name: 'SeyfertError', code: 'API_Not Found_10008', status: 404 },
					callerData: { arrayBufferLength: 3, bytes: [1, 2, 3], view: [10, 11] },
				});
			} finally {
				clearTimeout(timer);
			}
			expect(uploads).toEqual([
				{ 'buffer.bin': [7, 8, 9], 'uint8array.bin': [1, 2, 3], 'arraybuffer.bin': [4, 5, 6], 'view.bin': [10, 11] },
			]);
		}

		test('uploads every binary file type and returns REST failures from a worker thread', async () => {
			const { uploads, rest } = discordApi();
			const result = Promise.withResolvers<unknown>();
			let worker: Worker | undefined;
			try {
				const manager = new WorkerManager({
					mode: 'threads',
					path: fixture,
					token: 'header.payload.signature',
					intents: 0,
					info: gatewayInfo(),
					heartbeaterInterval: 0,
					workerProxy: true,
					handleWorkerMessage(message) {
						if ((message as { type: string }).type === 'FIXTURE_RESULT') result.resolve(message);
					},
				});
				manager.setRest(rest);
				// How much memory each received file holds, to catch views that drag their whole buffer along.
				const backingSizes: number[][] = [];
				const request = rest.request.bind(rest);
				vi.spyOn(rest, 'request').mockImplementation((method, url, options) => {
					if (options?.files) {
						backingSizes.push(
							options.files.map(({ data }) =>
								data instanceof ArrayBuffer ? data.byteLength : (data as Uint8Array).buffer.byteLength,
							),
						);
					}
					return request(method, url, options);
				});
				worker = manager.createWorker({ ...gatewayWorkerData(), path: fixture, mode: 'threads', workerProxy: true });
				manager.set(0, worker);
				const exited = new Promise<never>((_, reject) => {
					worker!.once('error', reject);
					worker!.once('exit', code => reject(new Error(`Worker exited with code ${code}`)));
				});
				await expectProxiedRest(result.promise, exited, uploads);
				expect(backingSizes).toEqual([[3, 3, 3, 2]]);
			} finally {
				await worker?.terminate();
				vi.unstubAllGlobals();
			}
		});

		// Forked-child JSON IPC runs on Node only, like the cluster transport suite.
		test.skipIf(Boolean(process.versions.bun))(
			'uploads every binary file type and returns REST failures from a cluster worker',
			async () => {
				const { uploads, rest } = discordApi();
				const child = fork(fixture, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
				try {
					const manager = new WorkerManager({
						mode: 'clusters',
						path: fixture,
						token: 'header.payload.signature',
						intents: 0,
						info: gatewayInfo(),
						heartbeaterInterval: 0,
						workerProxy: true,
					});
					manager.setRest(rest);
					// The manager only needs the cluster worker's IPC surface.
					manager.set(0, {
						isConnected: () => child.connected,
						send: (message: unknown, callback: (error: Error | null) => void) => child.send(message as never, callback),
					} as never);
					const result = new Promise(resolveResult => {
						child.on('message', message => {
							if ((message as { type: string }).type === 'FIXTURE_RESULT') resolveResult(message);
							else void manager.handleWorkerMessage(message as never);
						});
					});
					const exited = once(child, 'exit').then(([code]) => {
						throw new Error(`Child exited with code ${code}`);
					});
					await expectProxiedRest(result, exited, uploads);
				} finally {
					if (child.exitCode === null && child.signalCode === null) {
						const exit = once(child, 'exit');
						child.kill();
						await exit;
					}
					vi.unstubAllGlobals();
				}
			},
			15_000,
		);
	});
});

type FakeMessage = { type: string; [key: string]: any };
type FakeBehavior = {
	neverReady?: boolean;
	crash?: boolean;
	failSpawn?: boolean;
	unreachable?: boolean;
	exitOnActivation?: boolean;
	cannotStop?: boolean;
	/** Stops answering heartbeats. */
	hung?: boolean;
};

/** In-process workers that follow the worker side of the manager protocol over a custom adapter. */
function hotReloadHarness(
	options: {
		workers?: number;
		behavior?: (workerId: number, generation: number) => FakeBehavior;
		/** Draining workers acknowledge only once this settles. */
		holdDrain?: Promise<void>;
		heartbeaterInterval?: number;
	} = {},
) {
	const workers = options.workers ?? 2;
	const log: string[] = [];
	const waiters: Array<{ check: () => boolean; resolve: () => void }> = [];
	const notify = () => {
		for (let i = waiters.length - 1; i >= 0; i--) {
			if (waiters[i]!.check()) {
				const [waiter] = waiters.splice(i, 1);
				waiter!.resolve();
			}
		}
	};
	const waitUntil = (check: () => boolean) => {
		if (check()) return Promise.resolve();
		return new Promise<void>(resolve => {
			waiters.push({ check, resolve });
		});
	};
	const pushLog = (entry: string) => {
		log.push(entry);
		notify();
	};
	const instances = new Map<string, { shards: number[]; connected: Set<number> }>();
	const replies = new Map<string, FakeMessage[]>();
	let manager!: WorkerManager;

	const send = (workerId: number, generation: number, message: FakeMessage) => {
		setImmediate(() => {
			void manager.handleWorkerMessage(JSON.parse(JSON.stringify({ ...message, workerId })), generation).then(notify);
		});
	};
	const receive = (workerId: number, generation: number, body: FakeMessage) => {
		const key = `${workerId}:${generation}`;
		const instance = instances.get(key);
		if (!instance) return;
		(replies.get(key) ?? replies.set(key, []).get(key)!).push(body);
		notify();
		switch (body.type) {
			case 'SPAWN_SHARDS':
				for (const shardId of instance.shards) send(workerId, generation, { type: 'CONNECT_QUEUE', shardId });
				break;
			case 'ALLOW_CONNECT':
				instance.connected.add(body.shardId);
				if (instance.connected.size !== instance.shards.length) break;
				send(workerId, generation, { type: 'WORKER_SHARDS_CONNECTED' });
				if (options.behavior?.(workerId, generation).crash) {
					setImmediate(() => manager.handleWorkerExit(workerId, generation, new Error('replacement crashed')));
				} else if (!options.behavior?.(workerId, generation).neverReady) {
					send(workerId, generation, { type: 'WORKER_READY' });
				}
				break;
			case 'BOT_READY':
				pushLog('bot ready');
				break;
			case 'HOT_RELOAD_ACTIVATE':
			case 'HOT_RELOAD_STOP':
			case 'HOT_RELOAD_DRAIN':
				pushLog(`${body.type.slice('HOT_RELOAD_'.length).toLowerCase()} ${key}`);
				if (body.type === 'HOT_RELOAD_ACTIVATE' && options.behavior?.(workerId, generation).exitOnActivation) {
					setImmediate(() =>
						manager.handleWorkerExit(workerId, generation, new Error('replacement exited during activation')),
					);
					break;
				}
				void Promise.resolve(body.type === 'HOT_RELOAD_DRAIN' ? options.holdDrain : undefined).then(() =>
					send(workerId, generation, {
						type: 'HOT_RELOAD_ACK',
						nonce: body.nonce,
					}),
				);
				break;
			case 'HOT_RELOAD_RESULT':
				pushLog(`result ${key}`);
				break;
			case 'EXECUTE_EVAL':
				send(workerId, generation, { type: 'EVAL_RESPONSE', nonce: body.nonce, response: key });
				break;
			case 'HEARTBEAT':
				if (!options.behavior?.(workerId, generation).hung) send(workerId, generation, { type: 'ACK_HEARTBEAT' });
				break;
		}
	};

	manager = new WorkerManager({
		mode: 'custom',
		token: 'token',
		intents: 0,
		info: { ...gatewayInfo(), shards: workers },
		totalShards: workers,
		shardsPerWorker: 1,
		workers,
		heartbeaterInterval: options.heartbeaterInterval ?? 0,
		adapter: {
			spawn(workerData) {
				const generation = workerData.generation ?? 0;
				if (options.behavior?.(workerData.workerId, generation).failSpawn) {
					return Promise.reject(new Error('replacement failed to load'));
				}
				instances.set(`${workerData.workerId}:${generation}`, { shards: workerData.shards, connected: new Set() });
				send(workerData.workerId, generation, { type: 'WORKER_START' });
				return undefined;
			},
			postMessage(workerId, body, generation = 0) {
				if (
					(body as FakeMessage).type === 'HOT_RELOAD_ACTIVATE' &&
					options.behavior?.(workerId, generation).unreachable
				) {
					throw new Error('replacement unreachable');
				}
				if ((body as FakeMessage).type === 'HOT_RELOAD_STOP' && options.behavior?.(workerId, generation).cannotStop) {
					throw new Error('old worker unreachable');
				}
				setImmediate(() => receive(workerId, generation, body as FakeMessage));
			},
			terminate(workerId, generation) {
				pushLog(`terminate ${workerId}:${generation}`);
				instances.delete(`${workerId}:${generation}`);
			},
		},
	});
	manager.connectQueue = new ConnectQueue(0, 16);

	return {
		manager,
		log,
		replies,
		send,
		waitUntil,
		request(workerId: number, nonce: string, requestOptions: object = {}) {
			send(workerId, 0, { type: 'HOT_RELOAD_REQUEST', nonce, options: requestOptions });
		},
		async start() {
			manager.prepareWorkers(WorkerManager.prepareSpaces({ shardStart: 0, shardEnd: workers, shardsPerWorker: 1 }));
			await manager.workerQueue.shift()!();
			await waitUntil(() => log.includes('bot ready'));
		},
	};
}

describe('WorkerManager hot reload', () => {
	test('stops old dispatch before activating replacements and reroutes worker requests', async () => {
		const harness = hotReloadHarness();
		await harness.start();
		const progress: string[] = [];

		const result = await harness.manager.hotReload({
			drainTimeout: 10,
			onProgress: event => progress.push(`${event.workerId} ${event.stage}`),
		});

		expect(result.workers.map(({ workerId, ok }) => ({ workerId, ok }))).toEqual([
			{ workerId: 0, ok: true },
			{ workerId: 1, ok: true },
		]);
		const stages = ['spawning', 'connecting', 'ready', 'switching', 'draining', 'done'];
		expect(progress).toEqual([...stages.map(stage => `0 ${stage}`), ...stages.map(stage => `1 ${stage}`)]);
		// Stop admitting old dispatches before activating the replacement.
		expect(harness.log.filter(line => !line.startsWith('bot'))).toEqual([
			'stop 0:0',
			'activate 0:1',
			'drain 0:0',
			'terminate 0:0',
			'stop 1:0',
			'activate 1:2',
			'drain 1:0',
			'terminate 1:0',
		]);
		expect(harness.replies.get('0:1')?.find(body => body.type === 'HOT_RELOAD_ACTIVATE')).toMatchObject({
			botReady: true,
		});
		expect(harness.replies.get('1:2')?.find(body => body.type === 'HOT_RELOAD_ACTIVATE')).toMatchObject({
			botReady: false,
		});
		// Requests now reach the replacements, which got their shards through the connect queue.
		await expect(harness.manager.tellWorkers(() => null, {})).resolves.toEqual(['0:1', '1:2']);
		expect(harness.replies.get('0:1')?.find(body => body.type === 'ALLOW_CONNECT')).toMatchObject({ shardId: 0 });
	});

	test('resharding after a hot reload keeps routing to the replacement', async () => {
		const harness = hotReloadHarness({ workers: 1 });
		await harness.start();
		await harness.manager.hotReload({ drainTimeout: 10 });
		await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:1');

		// What the resharding check does once Discord recommends more shards: the existing worker is kept.
		Reflect.set(harness.manager, '_info', { ...gatewayInfo(), shards: 2 });
		harness.manager.prepareWorkers(
			WorkerManager.prepareSpaces({ shardStart: 0, shardEnd: 2, shardsPerWorker: 1 }),
			true,
		);
		await harness.manager.reshardingWorkerQueue.shift()!();

		await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:1');
		expect(harness.replies.get('0:1')?.map(body => body.type)).toContain('WORKER_ALREADY_EXISTS_RESHARDING');
	});

	test('keeps the old worker when its replacement crashes, fails to load, or times out before ready', async () => {
		for (const [behavior, error] of [
			[{ crash: true }, /replacement crashed/],
			[{ failSpawn: true }, /replacement failed to load/],
			[{ neverReady: true }, /not ready within 50ms/],
		] as const) {
			const useTimers = Boolean('neverReady' in behavior && behavior.neverReady);
			if (useTimers) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			try {
				const harness = hotReloadHarness({
					behavior: (workerId, generation) => (workerId === 0 && generation > 0 ? behavior : {}),
				});
				await harness.start();
				const progress: string[] = [];

				const reloading = harness.manager.hotReload({
					readyTimeout: 50,
					onProgress: event => progress.push(event.stage),
				});
				if (useTimers) {
					// Let the replacement connect its shard first, so only its missing READY trips the timeout.
					await harness.waitUntil(
						() => harness.replies.get('0:1')?.some(reply => reply.type === 'ALLOW_CONNECT') ?? false,
					);
					await vi.advanceTimersByTimeAsync(50);
				}
				const result = await reloading;

				expect(result.workers).toEqual([
					{ workerId: 0, ok: false, error: expect.stringMatching(error), ms: expect.any(Number) },
				]);
				expect(progress.at(-1)).toBe('failed');
				// Nothing was switched, stopped or drained, and worker 1 was not attempted.
				expect(harness.log.filter(line => !line.startsWith('bot') && !line.startsWith('terminate'))).toEqual([]);
				await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:0');
			} finally {
				if (useTimers) vi.useRealTimers();
			}
		}
	});

	test('rolls back to the old worker when activation exits or stop fails', async () => {
		{
			const harness = hotReloadHarness({
				behavior: (workerId, generation) => ({ exitOnActivation: workerId === 0 && generation > 0 }),
			});
			await harness.start();

			const result = await harness.manager.hotReload();
			expect(result.workers).toEqual([
				{ workerId: 0, ok: false, error: 'replacement exited during activation', ms: expect.any(Number) },
			]);
			expect(harness.log.filter(line => !line.startsWith('bot'))).toEqual([
				'stop 0:0',
				'activate 0:1',
				'activate 0:0',
				'terminate 0:1',
			]);
			expect(harness.manager.promises.size).toBe(0);
			await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:0');
		}

		{
			const harness = hotReloadHarness({
				behavior: (workerId, generation) => (workerId === 0 && generation === 0 ? { cannotStop: true } : {}),
			});
			await harness.start();

			const result = await harness.manager.hotReload();
			expect(result.workers).toEqual([
				{ workerId: 0, ok: false, error: 'old worker unreachable', ms: expect.any(Number) },
			]);
			expect(harness.log.filter(line => !line.startsWith('bot'))).toEqual(['activate 0:0', 'terminate 0:1']);
			await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:0');
		}
	});

	test('rejects unready, concurrent, unknown-worker, and non-terminable hot reloads', async () => {
		{
			const harness = hotReloadHarness({
				behavior: (workerId, generation) => (workerId === 1 && generation === 0 ? { neverReady: true } : {}),
			});
			harness.manager.prepareWorkers(WorkerManager.prepareSpaces({ shardStart: 0, shardEnd: 2, shardsPerWorker: 1 }));
			await harness.manager.workerQueue.shift()!();
			await harness.waitUntil(() => harness.manager.size === 2);

			await expect(harness.manager.hotReload()).rejects.toSatisfy(error =>
				SeyfertError.is(error, 'HOT_RELOAD_UNSUPPORTED'),
			);
		}

		const harness = hotReloadHarness();
		await harness.start();

		const running = harness.manager.hotReload({ drainTimeout: 10 });
		const second = harness.manager.hotReload();
		await expect(second).rejects.toSatisfy(error => SeyfertError.is(error, 'HOT_RELOAD_IN_PROGRESS'));
		await expect(running).resolves.toMatchObject({ workers: [{ ok: true }, { ok: true }] });

		await expect(harness.manager.hotReload({ workerIds: [5] })).rejects.toSatisfy(error =>
			SeyfertError.is(error, 'WORKER_NOT_FOUND'),
		);

		const adapter = harness.manager.options.mode === 'custom' ? harness.manager.options.adapter : undefined;
		delete adapter!.terminate;
		await expect(harness.manager.hotReload()).rejects.toSatisfy(error =>
			SeyfertError.is(error, 'HOT_RELOAD_UNSUPPORTED'),
		);
	});

	test('keeps going after a failure with continueOnError', async () => {
		const harness = hotReloadHarness({
			behavior: (workerId, generation) => (workerId === 0 && generation > 0 ? { crash: true } : {}),
		});
		await harness.start();

		const result = await harness.manager.hotReload({ continueOnError: true, drainTimeout: 10 });

		expect(result.workers.map(({ workerId, ok }) => ({ workerId, ok }))).toEqual([
			{ workerId: 0, ok: false },
			{ workerId: 1, ok: true },
		]);
		await expect(harness.manager.tellWorkers(() => null, {})).resolves.toEqual(['0:0', '1:2']);
	});

	test('answers the original instance after a swap with default generation', async () => {
		let releaseDrain!: () => void;
		const harness = hotReloadHarness({
			holdDrain: new Promise<void>(resolve => {
				releaseDrain = resolve;
			}),
		});
		await harness.start();
		let releaseCache!: () => void;
		const cacheHeld = new Promise<void>(resolve => {
			releaseCache = resolve;
		});
		harness.manager.cacheAdapter = {
			async get() {
				await cacheHeld;
				return 'cached';
			},
		} as never;

		// The active worker asks the cache, and the reload swaps it out before the answer is ready.
		const request = harness.manager.handleWorkerMessage(
			{ type: 'CACHE_REQUEST', workerId: 0, nonce: 'cache-request', method: 'get', args: ['key'] },
			undefined,
		);
		const reload = harness.manager.hotReload({ workerIds: [0] });
		await harness.waitUntil(() => harness.log.includes('drain 0:0'));
		releaseCache();
		await request;

		await harness.waitUntil(() => Boolean(harness.replies.get('0:0')?.some(body => body.type === 'CACHE_RESULT')));
		expect(harness.replies.get('0:0')?.find(body => body.type === 'CACHE_RESULT')).toMatchObject({
			nonce: 'cache-request',
			result: 'cached',
		});
		expect(harness.replies.get('0:1')?.some(body => body.type === 'CACHE_RESULT')).toBe(false);
		releaseDrain();
		await expect(reload).resolves.toMatchObject({ workers: [{ ok: true }] });
	});

	test('custom IPC delivery finishes activation while readiness handlers are still running', async () => {
		const harness = hotReloadHarness({ workers: 1 });
		await harness.start();
		let release!: () => void;
		const readiness = new Promise<void>(resolve => {
			release = resolve;
		});
		const client = new WorkerClient({
			postMessage: body => harness.manager.handleWorkerMessage(body as never, 1),
		});
		const runEvent = vi
			.spyOn(client.events, 'runEvent')
			.mockImplementation(name => (name === 'WORKER_SHARDS_CONNECTED' ? readiness : Promise.resolve()));
		let reload: ReturnType<WorkerManager['hotReload']> | undefined;
		try {
			client.setWorkerData({ ...gatewayWorkerData(), hotReload: true, generation: 1 });
			await (client as unknown as { onPacket(packet: object, shardId: number): Promise<unknown> }).onPacket(
				{
					t: 'READY',
					d: { user: { id: '1', username: 'bot' }, application: { id: '2', flags: 0 } },
				},
				0,
			);
			if (harness.manager.options.mode !== 'custom') throw new Error('Expected custom mode');
			const adapter = harness.manager.options.adapter;
			const postMessage = adapter.postMessage.bind(adapter);
			adapter.postMessage = (id, body, generation) =>
				(body as FakeMessage).type === 'HOT_RELOAD_ACTIVATE' && generation === 1
					? client.handleManagerMessages(body as never)
					: postMessage(id, body, generation);
			reload = harness.manager.hotReload({ drainTimeout: 10 });
			await harness.waitUntil(() => harness.log.includes('terminate 0:0'));
			await expect(reload).resolves.toMatchObject({ workers: [{ ok: true }] });
		} finally {
			release();
			await reload;
			await new Promise(resolve => setImmediate(resolve));
			runEvent.mockRestore();
			client.setWorkerData(gatewayWorkerData());
		}
	});

	test.each(['throw', 'reject'])('a termination failure still allows heartbeat replacement (%s)', async mode => {
		vi.useFakeTimers();
		const failure = new Error('worker already exited');
		const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const spawn = vi.fn();
		const manager = new WorkerManager({
			mode: 'custom',
			token: 'token',
			intents: 0,
			info: gatewayInfo(),
			shardsPerWorker: 1,
			heartbeaterInterval: 1_000,
			adapter: {
				spawn,
				postMessage() {},
				terminate() {
					if (mode === 'throw') throw failure;
					return Promise.reject(failure);
				},
			},
		});
		try {
			manager.prepareWorkers([[0]]);
			await manager.workerQueue.shift()!();
			await vi.advanceTimersByTimeAsync(2_000);
			expect(log).toHaveBeenCalledWith(expect.any(String), failure);
			expect(spawn).toHaveBeenCalledTimes(2);
			expect(manager.has(0)).toBe(true);
		} finally {
			manager.heartbeater.unregister(0);
			log.mockRestore();
			vi.useRealTimers();
		}
	});

	test('a heartbeat respawn stops the unresponsive hot reload replacement before starting over', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let hung = false;
		const harness = hotReloadHarness({
			workers: 1,
			heartbeaterInterval: 1_000,
			behavior: (_workerId, generation) => ({ hung: hung && generation === 1 }),
		});
		try {
			await harness.start();
			await harness.manager.hotReload({ drainTimeout: 10 });
			await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:1');
			if (harness.manager.options.mode !== 'custom') throw new Error('Expected custom mode');
			const adapter = harness.manager.options.adapter;
			const spawn = adapter.spawn.bind(adapter);
			const respawned = Promise.withResolvers<void>();
			adapter.spawn = (workerData, env) => {
				harness.log.push(`spawn ${workerData.workerId}:${workerData.generation ?? 0}`);
				respawned.resolve();
				return spawn(workerData, env);
			};

			hung = true;
			// The first tick sends a heartbeat the replacement never answers; the next one replaces it.
			await vi.advanceTimersByTimeAsync(2_000);
			await respawned.promise;

			expect(harness.log.filter(line => line.startsWith('terminate') || line.startsWith('spawn'))).toEqual([
				'terminate 0:0',
				'terminate 0:1',
				'spawn 0:0',
			]);
			// The new worker starts as generation 0 again and answers instead of the stopped instance.
			await expect(harness.manager.tellWorker(0, () => null, {})).resolves.toBe('0:0');
		} finally {
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});

	test('answers a requesting worker before it is told to drain', async () => {
		const harness = hotReloadHarness();
		await harness.start();

		harness.request(0, 'request-0', { drainTimeout: 10 });
		await harness.waitUntil(() => harness.log.includes('terminate 1:0'));

		const log = harness.log.filter(line => !line.startsWith('bot'));
		expect(log.indexOf('result 0:0')).toBeGreaterThan(log.indexOf('activate 0:1'));
		expect(log.indexOf('result 0:0')).toBeLessThan(log.indexOf('drain 0:0'));
		const answer = harness.replies.get('0:0')?.find(body => body.type === 'HOT_RELOAD_RESULT');
		expect(answer?.result.workers).toEqual([{ workerId: 0, ok: true, ms: expect.any(Number) }]);
		expect(harness.replies.get('0:0')?.filter(body => body.type === 'HOT_RELOAD_RESULT')).toHaveLength(1);
		expect(harness.replies.get('0:0')?.some(body => body.type === 'HOT_RELOAD_PROGRESS')).toBe(true);
	});
});

type Shard = ReturnType<WorkerClient['createShard']>;

/**
 * A real WorkerManager and WorkerClient (worker 0) talking over a custom adapter with JSON IPC. Only the gateway
 * socket is faked: a connecting shard receives READY and GUILDS_READY through its own payload handler.
 */
async function startReshardingBot(clientOptions: WorkerClientOptions = {}) {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	const connected: number[] = [];
	const spawned: Record<string, unknown>[] = [];
	const terminated: [number, number][] = [];
	const forwarded: [number, number, string][] = [];
	const state = { hung: false };
	// The class the library's own modules load, which a direct test import of the shard module may not share.
	const probe = new WorkerClient();
	probe.setWorkerData(gatewayWorkerData());
	const shardPrototype: Shard = Object.getPrototypeOf(probe.createShard(0, { info: gatewayInfo(), compress: false }));
	const connect = vi.spyOn(shardPrototype, 'connect').mockImplementation(async function (this: Shard) {
		connected.push(this.id);
		this.data.session_id = `session-${this.id}`;
		this.isReady = true;
		const totalShards = this.options.info.shards;
		setImmediate(() => {
			void this.options.handlePayload(this.id, readyPacket(this.id, totalShards) as never);
			void this.options.handlePayload(this.id, { t: 'GUILDS_READY', op: 0, s: 2 } as never);
		});
	});
	const disconnect = vi.spyOn(shardPrototype, 'disconnect').mockImplementation(() => undefined);
	const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	const info = (shards: number) => ({
		...gatewayInfo(),
		shards,
		session_start_limit: { ...gatewayInfo().session_start_limit, max_concurrency: 16 },
	});
	const encode = (value: unknown) => JSON.parse(JSON.stringify(value));
	let client: WorkerClient | undefined;
	const manager: WorkerManager = new WorkerManager({
		mode: 'custom',
		token: 'header.payload.signature',
		intents: 0,
		info: info(1),
		heartbeaterInterval: 5_000,
		properties: { browser: 'Discord iOS' },
		getRC: async () =>
			({ token: 'header.payload.signature', intents: 0, debug: false, locations: { base: '' } }) as never,
		// Discord now recommends two shards for a bot started with one.
		resharding: { interval: 1_000, percentage: 80, getInfo: async () => info(2) },
		handlePayload(shardId, workerId, packet) {
			forwarded.push([shardId, workerId, packet.t]);
		},
		adapter: {
			spawn(workerData) {
				spawned.push(encode(workerData));
				// A respawn after a missed heartbeat only needs to be observed.
				if (client) return;
				client = new WorkerClient({
					...clientOptions,
					postMessage(body) {
						setImmediate(() => void manager.handleWorkerMessage(encode(body)));
					},
				});
				client.setWorkerData(encode(workerData));
				setImmediate(() => void client!.postMessage({ type: 'WORKER_START', workerId: 0 }));
			},
			postMessage(_workerId, body) {
				if ((body as FakeMessage).type === 'HEARTBEAT' && state.hung) return;
				setImmediate(() => void client!.handleManagerMessages(encode(body)));
			},
			terminate(workerId, generation) {
				terminated.push([workerId, generation]);
			},
		},
	});
	const waitFor = async (check: () => boolean) => {
		const deadline = Date.now() + 2_000;
		while (!check()) {
			if (Date.now() > deadline) throw new Error('Timed out waiting for the workers');
			await new Promise(resolve => setTimeout(resolve, 5));
		}
	};
	const stop = () => {
		vi.clearAllTimers();
		vi.useRealTimers();
		for (const pending of manager.promises.values()) clearTimeout(pending.timeout);
		connect.mockRestore();
		disconnect.mockRestore();
		logError.mockRestore();
		client?.setWorkerData(gatewayWorkerData());
	};
	try {
		await manager.start();
		await waitFor(() => Boolean(client?.me) && connected.length === 1);
		// Identify pacing is covered by the ConnectQueue tests; here shard 0 identifies again for the new layout at once.
		manager.connectQueue = new ConnectQueue(0, 16);
		await vi.advanceTimersByTimeAsync(1_000);
		await waitFor(() => client!.workerData.totalShards === 2 && manager.totalShards === 2);
	} catch (error) {
		stop();
		throw error;
	}
	return { manager, client: client!, connected, spawned, terminated, forwarded, state, logError, waitFor, stop };
}

function readyPacket(shardId: number, totalShards: number) {
	return {
		t: 'READY',
		op: 0,
		s: 1,
		d: {
			v: 10,
			user: { id: '1', username: 'bot', discriminator: '0', avatar: null, global_name: null, bot: true },
			guilds: [],
			session_id: `session-${shardId}`,
			resume_gateway_url: 'wss://gateway.discord.gg',
			shard: [shardId, totalShards],
			application: { id: '1', flags: 0 },
		},
	};
}

describe('WorkerManager resharding', () => {
	test('an existing worker connects every shard of its new range', async () => {
		const bot = await startReshardingBot();
		try {
			// Startup connected shard 0; the reshard connects the whole new range on worker 0.
			expect(bot.connected).toEqual([0, 0, 1]);
			expect([...bot.client.shards.keys()]).toEqual([0, 1]);
			expect(bot.client.workerData).toMatchObject({ shards: [0, 1], totalShards: 2, totalWorkers: 1 });
			expect(bot.manager.calculateWorkerId(1)).toBe(0);
			expect(bot.manager.totalWorkers).toBe(1);
		} finally {
			bot.stop();
		}
	});

	test('resharded shards identify like normal shards and keep forwarding payloads', async () => {
		const bot = await startReshardingBot({ sendPayloadToParent: true });
		try {
			for (const shard of bot.client.shards.values()) {
				expect(shard.options.properties).toMatchObject({ browser: 'Discord iOS' });
			}
			bot.forwarded.length = 0;
			await bot.client.shards
				.get(0)!
				.options.handlePayload(0, { t: 'GUILD_UPDATE', op: 0, s: 3, d: { id: '1', name: 'guild' } } as never);
			await bot.waitFor(() => bot.forwarded.length === 1);
			expect(bot.forwarded).toEqual([[0, 0, 'GUILD_UPDATE']]);
		} finally {
			bot.stop();
		}
	});

	test('a worker that misses its heartbeat after a reshard is stopped and respawned on the new layout', async () => {
		const bot = await startReshardingBot();
		try {
			const spawns = bot.spawned.length;
			bot.state.hung = true;
			// One heartbeat goes unanswered and the next tick replaces the worker.
			await vi.advanceTimersByTimeAsync(12_000);
			await bot.waitFor(() => bot.spawned.length > spawns);

			expect(bot.terminated).toEqual([[0, 0]]);
			expect(bot.spawned.slice(spawns)).toEqual([
				expect.objectContaining({ workerId: 0, shards: [0, 1], totalShards: 2, totalWorkers: 1, resharding: false }),
			]);
			expect(bot.manager.has(0)).toBe(true);
			expect(bot.logError).not.toHaveBeenCalled();
		} finally {
			bot.stop();
		}
	});

	test('a worker that misses its heartbeat during a reshard is respawned into it', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const spawned: Record<string, unknown>[] = [];
		const terminated: [number, number][] = [];
		const posted: [number, string, Record<string, unknown>][] = [];
		const answering = new Set<number>();
		const info = (shards: number) => ({ ...gatewayInfo(), shards });
		// Discord recommends four shards once; later checks find nothing to do.
		const getInfo = vi.fn(async () => info(2)).mockResolvedValueOnce(info(4));
		const manager: WorkerManager = new WorkerManager({
			mode: 'custom',
			token: 'header.payload.signature',
			intents: 0,
			info: info(2),
			shardsPerWorker: 1,
			heartbeaterInterval: 5_000,
			getRC: async () =>
				({ token: 'header.payload.signature', intents: 0, debug: false, locations: { base: '' } }) as never,
			resharding: { interval: 1_000, percentage: 80, getInfo },
			adapter: {
				spawn(workerData) {
					spawned.push(JSON.parse(JSON.stringify(workerData)));
				},
				postMessage(workerId, body) {
					const { type, ...rest } = body as FakeMessage;
					posted.push([workerId, type, rest]);
					if (type === 'HEARTBEAT' && answering.has(workerId))
						void manager.handleWorkerMessage({ type: 'ACK_HEARTBEAT', workerId } as never);
				},
				terminate(workerId, generation) {
					terminated.push([workerId, generation]);
				},
			},
		});
		const send = (type: string, workerId: number) => manager.handleWorkerMessage({ type, workerId } as never);
		const waitFor = async (check: () => boolean) => {
			const deadline = Date.now() + 2_000;
			while (!check()) {
				if (Date.now() > deadline) throw new Error('Timed out waiting for the workers');
				await new Promise(resolve => setTimeout(resolve, 5));
			}
		};
		const respawnedSince = (count: number) => spawned.slice(count);
		try {
			await manager.start();
			await send('WORKER_SHARDS_CONNECTED', 0);
			expect(spawned.map(data => data.shards)).toEqual([[0], [1]]);

			// The reshard reaches worker 0 first; worker 1 is still waiting in the reshard queue.
			await vi.advanceTimersByTimeAsync(1_000);
			await waitFor(() => posted.some(([id, type]) => id === 0 && type === 'WORKER_ALREADY_EXISTS_RESHARDING'));

			// Both hang. Worker 0 already joined the reshard and comes back as a resharding worker; worker 1 comes
			// back on the current layout and joins the reshard when its queue entry runs.
			let count = spawned.length;
			await vi.advanceTimersByTimeAsync(10_000);
			await waitFor(() => spawned.length === count + 2);
			expect(terminated).toEqual([
				[1, 0],
				[0, 0],
			]);
			expect(respawnedSince(count)).toEqual([
				expect.objectContaining({ workerId: 1, shards: [1], totalShards: 2, totalWorkers: 2, resharding: false }),
				expect.objectContaining({ workerId: 0, shards: [0], totalShards: 4, totalWorkers: 4, resharding: true }),
			]);
			answering.add(0).add(1);

			await send('WORKER_READY_RESHARDING', 0);
			await waitFor(() => posted.some(([id, type]) => id === 1 && type === 'WORKER_ALREADY_EXISTS_RESHARDING'));
			count = spawned.length;
			await send('WORKER_READY_RESHARDING', 1);
			await waitFor(() => spawned.length === count + 1);
			expect(respawnedSince(count)).toEqual([
				expect.objectContaining({ workerId: 2, shards: [2], totalShards: 4, resharding: true }),
			]);

			// A worker the reshard created hangs before the new layout takes over.
			count = spawned.length;
			await vi.advanceTimersByTimeAsync(10_000);
			await waitFor(() => spawned.length === count + 1);
			expect(terminated.at(-1)).toEqual([2, 0]);
			expect(respawnedSince(count)).toEqual([
				expect.objectContaining({ workerId: 2, shards: [2], totalShards: 4, totalWorkers: 4, resharding: true }),
			]);

			// The reshard still completes with every worker of the new layout.
			await send('WORKER_READY_RESHARDING', 2);
			await waitFor(() => manager.has(3));
			await send('WORKER_READY_RESHARDING', 3);
			for (const id of [0, 1, 2, 3]) await send('DISCONNECTED_ALL_SHARDS_RESHARDING', id);
			const connectAll = posted.filter(([, type]) => type === 'CONNECT_ALL_SHARDS_RESHARDING');
			expect(connectAll.map(([id]) => id).sort()).toEqual([0, 1, 2, 3]);
			expect(connectAll.map(([, , body]) => body)).toEqual(Array(4).fill({ totalShards: 4, totalWorkers: 4 }));
			expect(manager.totalShards).toBe(4);
			expect(manager.calculateWorkerId(3)).toBe(3);
			expect(logError).not.toHaveBeenCalled();
		} finally {
			vi.clearAllTimers();
			vi.useRealTimers();
			logError.mockRestore();
		}
	});
});

describe('WorkerClient resharding', () => {
	function reshardingClient(options: WorkerClientOptions = {}) {
		const client = new WorkerClient({ ...options, postMessage() {} });
		const execute = vi.spyOn(client.events, 'execute');
		const runEvent = vi.spyOn(client.events, 'runEvent');
		const spawnResharding = (shards: number[], totalShards: number) =>
			client.handleManagerMessages({
				type: 'SPAWN_SHARDS_RESHARDING',
				shards,
				compress: false,
				info: { ...gatewayInfo(), shards: totalShards },
				properties: {} as never,
			});
		const receive = (shardId: number, packet: object) =>
			client.resharding.get(shardId)!.options.handlePayload(shardId, packet as never);
		const restore = () => {
			execute.mockRestore();
			runEvent.mockRestore();
			client.shards.clear();
			client.resharding.clear();
			client.setWorkerData(gatewayWorkerData());
		};
		return { client, execute, runEvent, spawnResharding, receive, restore };
	}
	// Discord routes a guild to shard (id >> 22) % shards.
	const guildOnShard = (shard: number) => String(BigInt(shard) << 22n);
	const guildCreate = (id: string, name: string) => ({
		t: 'GUILD_CREATE',
		op: 0,
		s: 1,
		d: { id, name, joined_at: '2026-01-01T00:00:00.000Z' },
	});

	test('a kept worker caches guilds moving in from another worker without running handlers', async () => {
		const userHook = vi.fn();
		const { client, execute, runEvent, spawnResharding, receive, restore } = reshardingClient({
			handlePayload: userHook,
		});
		try {
			// Three shards over workers [0, 1] and [2] become four over [0, 1] and [2, 3].
			client.setWorkerData({ ...gatewayWorkerData(), shards: [0, 1], totalShards: 3, totalWorkers: 2 });
			await client.handleManagerMessages({
				type: 'SPAWN_SHARDS',
				compress: false,
				info: { ...gatewayInfo(), shards: 3 },
				properties: {} as never,
			});
			const staying = guildOnShard(4); // old shard 1, new shard 0: this worker already has it
			const moving = guildOnShard(5); // old shard 2 on worker 1, new shard 1 on this worker
			await client.cache.onPacket(guildCreate(staying, 'from the old shard') as never);
			await spawnResharding([0, 1], 4);

			await receive(0, guildCreate(staying, 'from the resharding shard'));
			await receive(1, guildCreate(moving, 'moved'));

			expect(await client.cache.guilds?.raw(moving)).toMatchObject({ name: 'moved' });
			// The old shard keeps its guilds current; a second session must not apply the same events again.
			expect(await client.cache.guilds?.raw(staying)).toMatchObject({ name: 'from the old shard' });
			expect(userHook).not.toHaveBeenCalled();
			expect(execute).not.toHaveBeenCalled();
			expect(runEvent).not.toHaveBeenCalled();
		} finally {
			restore();
		}
	});

	test('a worker created by the reshard learns the bot user and its guilds before taking over', async () => {
		const { client, execute, runEvent, spawnResharding, receive, restore } = reshardingClient();
		try {
			client.setWorkerData({ ...gatewayWorkerData(), workerId: 1, shards: [2, 3], totalShards: 4, resharding: true });
			await spawnResharding([2, 3], 4);
			await receive(2, readyPacket(2, 4));
			await receive(2, guildCreate(guildOnShard(2), 'moved'));

			expect(client.me?.id).toBe('1');
			expect(client.applicationId).toBe('1');
			expect(await client.cache.guilds?.raw(guildOnShard(2))).toMatchObject({ name: 'moved' });
			expect(execute).not.toHaveBeenCalled();
			expect(runEvent).not.toHaveBeenCalled();
		} finally {
			restore();
		}
	});
});

describe('WorkerClient identify queue', () => {
	test('a re-identifying shard waits for the manager to grant its Identify slot', async () => {
		const posted: FakeMessage[] = [];
		const client = new WorkerClient({ postMessage: body => void posted.push(body as FakeMessage) });
		try {
			client.setWorkerData(gatewayWorkerData());
			const shard = client.createShard(0, { info: gatewayInfo(), compress: false });
			client.shards.set(0, shard);
			const reconnect = vi.spyOn(shard, 'connect').mockResolvedValue();
			const identify = vi.fn();

			// The Identify gate is an internal shard option, so it is absent from the emitted declarations.
			(shard.options as unknown as { queueIdentify(connect: () => void): unknown }).queueIdentify(identify);
			await new Promise(resolve => setImmediate(resolve));
			expect(posted).toEqual([{ type: 'CONNECT_QUEUE', shardId: 0, workerId: 0 }]);
			expect(identify).not.toHaveBeenCalled();

			await client.handleManagerMessages({ type: 'ALLOW_CONNECT', shardId: 0, presence: undefined });
			// The grant resumes the waiting reconnect instead of starting a second connection.
			expect(identify).toHaveBeenCalledTimes(1);
			expect(reconnect).not.toHaveBeenCalled();
		} finally {
			client.shards.clear();
			client.setWorkerData(gatewayWorkerData());
		}
	});

	test('a failing presence callback still grants the Identify slot, and the shard keeps its presence', async () => {
		const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const failure = new Error('presence failed');
		const encode = (value: unknown) => JSON.parse(JSON.stringify(value));
		let client!: WorkerClient;
		const manager = new WorkerManager({
			mode: 'custom',
			token: 'token',
			intents: 0,
			info: gatewayInfo(),
			heartbeaterInterval: 0,
			presence() {
				throw failure;
			},
			adapter: {
				spawn() {},
				postMessage: (_workerId, body) => client.handleManagerMessages(encode(body)),
			},
		});
		manager.set(0, {});
		manager.connectQueue = new ConnectQueue(0, 16);
		const handled: Promise<unknown>[] = [];
		client = new WorkerClient({
			postMessage: body => void handled.push(manager.handleWorkerMessage(encode(body))),
		});
		const presence = { since: null, activities: [], status: PresenceUpdateStatus.Idle, afk: false };
		try {
			client.setWorkerData(gatewayWorkerData());
			// A reconnect of a running shard, then one of a shard a reshard is still connecting.
			for (const resharding of [false, true]) {
				const shard = client.createShard(0, { info: gatewayInfo(), compress: false });
				(resharding ? client.resharding : client.shards).set(0, shard);
				shard.options.presence = presence;
				const identify = vi.fn();
				(shard.options as unknown as { queueIdentify(connect: () => void): unknown }).queueIdentify(identify);
				await Promise.all(handled.splice(0));
				// spawn() runs inside the connect queue, after the message handler returns.
				await new Promise(resolve => setImmediate(resolve));

				expect(identify, resharding ? 'resharding' : 'running').toHaveBeenCalledOnce();
				expect(shard.options.presence).toBe(presence);
				client.shards.clear();
				client.resharding.clear();
			}
			expect(logError).toHaveBeenCalledTimes(2);
			expect(logError).toHaveBeenCalledWith('[Worker #0] presence for shard #0 failed; connecting without it', failure);
		} finally {
			logError.mockRestore();
			client.shards.clear();
			client.resharding.clear();
			client.setWorkerData(gatewayWorkerData());
		}
	});
});

describe('WorkerClient hot reload', () => {
	function workerClient(options: WorkerClientOptions = {}) {
		const posted: FakeMessage[] = [];
		const client = new WorkerClient({
			...options,
			postMessage: body => {
				posted.push(body as FakeMessage);
			},
		});
		const onPacket = (packet: object) =>
			(client as unknown as { onPacket(packet: object, shardId: number): Promise<unknown> }).onPacket(packet, 0);
		return { client, posted, onPacket };
	}
	const workerData = (hotReload: boolean) => ({
		...gatewayWorkerData(),
		hotReload,
	});

	test('serializes hot reload hooks, ignores no-op activation, and bounds stalled hooks', async () => {
		{
			vi.useFakeTimers();
			const activated = vi.fn();
			const stopEntered = Promise.withResolvers<void>();
			const { client } = workerClient({
				hotReload: {
					onStop: () => {
						stopEntered.resolve();
						return new Promise(() => {});
					},
					onActivate: activated,
				},
			});
			const logWarn = vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
			try {
				client.setWorkerData(workerData(false));
				void client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
				await stopEntered.promise;
				const resuming = client.handleManagerMessages({
					type: 'HOT_RELOAD_ACTIVATE',
					nonce: 'rollback',
					botReady: false,
				});
				await vi.advanceTimersByTimeAsync(9_999);
				expect(activated).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1);
				await resuming;
				expect(activated).toHaveBeenCalledWith({ resumed: true });
				expect(logWarn).toHaveBeenCalledWith(
					'Hot reload onActivate hook is running while an earlier hook is still unfinished after 10000ms',
				);
			} finally {
				logWarn.mockRestore();
				vi.useRealTimers();
				client.setWorkerData(workerData(false));
			}
		}

		const calls: string[] = [];
		const stopEntered = Promise.withResolvers<void>();
		let releaseStop!: () => void;
		const { client } = workerClient({
			hotReload: {
				onStop: async () => {
					calls.push('stop started');
					stopEntered.resolve();
					await new Promise<void>(resolve => {
						releaseStop = resolve;
					});
					calls.push('stop finished');
				},
				onActivate: ({ resumed }) => calls.push(`activate resumed=${resumed}`),
			},
		});
		try {
			client.setWorkerData(workerData(false));
			await client.handleManagerMessages({ type: 'HOT_RELOAD_ACTIVATE', nonce: 'noop', botReady: false });
			expect(calls).toEqual([]);

			const stopping = client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
			await stopEntered.promise;
			expect(calls).toEqual(['stop started']);
			const resuming = client.handleManagerMessages({
				type: 'HOT_RELOAD_ACTIVATE',
				nonce: 'rollback',
				botReady: false,
			});
			await new Promise(resolve => setImmediate(resolve));
			expect(calls).toEqual(['stop started']);

			releaseStop();
			await Promise.all([stopping, resuming]);
			expect(calls).toEqual(['stop started', 'stop finished', 'activate resumed=true']);
		} finally {
			releaseStop?.();
			client.setWorkerData(workerData(false));
		}
	});

	test('app hooks follow the hot reload lifecycle, and re-activation after a stop is reported as resumed', async () => {
		const calls: string[] = [];
		const end = vi.fn(() => calls.push('shard end'));
		const { client } = workerClient({
			hotReload: {
				onActivate: ({ resumed }) => calls.push(`activate resumed=${resumed} state=${client.hotReloadState}`),
				onStop: () => calls.push(`stop state=${client.hotReloadState}`),
				onDrain: ({ timeout }) => calls.push(`drain timeout=${timeout} state=${client.hotReloadState}`),
			},
		});
		const close = vi.spyOn(client, 'close').mockImplementation(async () => {
			calls.push('plugin teardown');
		});
		try {
			// A replacement starts on standby and says so.
			client.setWorkerData(workerData(true));
			expect(client.hotReloadState).toBe('standby');
			expect(client.isHotReloadReplacement).toBe(true);
			await client.handleManagerMessages({ type: 'HOT_RELOAD_ACTIVATE', nonce: 'activate', botReady: false });
			expect(client.hotReloadState).toBe('active');

			// Its turn to be replaced: stopped, then taken back because the next replacement failed, then retired.
			await client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
			await client.handleManagerMessages({ type: 'HOT_RELOAD_ACTIVATE', nonce: 'rollback', botReady: false });
			await client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop-again' });
			client.shards.set(0, { end } as never);
			await client.handleManagerMessages({ type: 'HOT_RELOAD_DRAIN', nonce: 'drain', drainTimeout: 1_000 });

			expect(calls).toEqual([
				'activate resumed=false state=active',
				'stop state=stopped',
				'activate resumed=true state=active',
				'stop state=stopped',
				// The app saves its state before plugins are torn down and the shards end.
				'drain timeout=1000 state=stopped',
				'plugin teardown',
				'shard end',
			]);
		} finally {
			close.mockRestore();
			client.shards.clear();
			client.setWorkerData(workerData(false));
		}
	});

	test('bounds onDrain by drainTimeout, skips it past pending stop ACK, and isolates hook failures', async () => {
		{
			vi.useFakeTimers();
			let releaseStop!: () => void;
			let releaseAck!: () => void;
			const stopped = new Promise<void>(resolve => (releaseStop = resolve));
			const acknowledged = new Promise<void>(resolve => (releaseAck = resolve));
			const stop = vi.fn(() => stopped);
			const drain = vi.fn();
			const { client } = workerClient({ hotReload: { onStop: stop, onDrain: drain } });
			const close = vi.spyOn(client, 'close').mockResolvedValue(undefined);
			const send = vi.spyOn(client, 'postMessage').mockImplementation(async message => {
				if (message.type === 'HOT_RELOAD_ACK' && message.nonce === 'stop') {
					await acknowledged;
				}
			});
			const logWarn = vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
			let stopping: Promise<void> | undefined;
			try {
				client.setWorkerData(workerData(false));
				stopping = client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
				await vi.advanceTimersByTimeAsync(0);
				expect(stop).not.toHaveBeenCalled();

				const draining = client.handleManagerMessages({ type: 'HOT_RELOAD_DRAIN', nonce: 'drain', drainTimeout: 30 });
				await vi.advanceTimersByTimeAsync(30);
				await draining;
				expect(close).toHaveBeenCalledOnce();
				expect(drain).not.toHaveBeenCalled();

				releaseAck();
				releaseStop();
				await stopping;
				expect(stop).toHaveBeenCalledOnce();
				await vi.advanceTimersByTimeAsync(10_000);
				expect(drain).not.toHaveBeenCalled();
			} finally {
				releaseAck();
				releaseStop();
				await stopping;
				send.mockRestore();
				close.mockRestore();
				logWarn.mockRestore();
				vi.useRealTimers();
				client.setWorkerData(workerData(false));
			}
		}

		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const end = vi.fn();
		const { client, posted } = workerClient({
			hotReload: {
				onStop: () => {
					throw new Error('app stop failed');
				},
				onDrain: () => new Promise(() => {}),
			},
		});
		const logError = vi.spyOn(client.logger, 'error').mockImplementation(() => {});
		const logWarn = vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
		const close = vi.spyOn(client, 'close').mockResolvedValue(undefined);
		try {
			client.setWorkerData(workerData(false));
			client.shards.set(0, { end } as never);
			await client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
			expect(posted).toContainEqual({ type: 'HOT_RELOAD_ACK', nonce: 'stop', workerId: 0 });
			expect(logError).toHaveBeenCalledWith('Hot reload onStop hook failed', expect.any(Error));

			const draining = client.handleManagerMessages({ type: 'HOT_RELOAD_DRAIN', nonce: 'drain', drainTimeout: 30 });
			await vi.advanceTimersByTimeAsync(30);
			await draining;
			expect(logWarn).toHaveBeenCalledWith('Hot reload onDrain hook did not finish within 30ms; continuing');
			expect(end).toHaveBeenCalledOnce();
			expect(posted.at(-1)).toEqual({ type: 'HOT_RELOAD_ACK', nonce: 'drain', workerId: 0 });
		} finally {
			logError.mockRestore();
			logWarn.mockRestore();
			close.mockRestore();
			vi.useRealTimers();
			client.shards.clear();
			client.setWorkerData(workerData(false));
		}
	});

	test('a replacement only builds its cache until it is activated, and a replaced worker ignores the gateway', async () => {
		const { client, posted, onPacket } = workerClient();
		// Handlers in the order they ran, as packet types and event names; every packet also fires RAW.
		const sequence: string[] = [];
		const botReadyDone = Promise.withResolvers<void>();
		const execute = vi.spyOn(client.events, 'execute').mockImplementation(async packet => {
			sequence.push(packet.t);
		});
		const runEvent = vi.spyOn(client.events, 'runEvent').mockImplementation(async (name, _client, packet) => {
			sequence.push(name === 'RAW' ? `RAW ${(packet as { t: string }).t}` : name);
			if (name === 'BOT_READY') botReadyDone.resolve();
		});
		try {
			client.setWorkerData(workerData(true));
			await onPacket({ t: 'READY', d: { user: { id: '1', username: 'bot' }, application: { id: '2', flags: 0 } } });
			await onPacket({
				t: 'GUILD_CREATE',
				d: { id: 'guild-1', name: 'standby', joined_at: '2026-01-01T00:00:00.000Z' },
			});
			await onPacket({ t: 'GUILDS_READY', d: { guilds: ['guild-1'] } });
			expect(sequence).toEqual([]);
			expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({ name: 'standby' });

			await client.handleManagerMessages({
				type: 'HOT_RELOAD_ACTIVATE',
				nonce: 'activate',
				botReady: true,
			});
			expect(posted).toContainEqual({ type: 'HOT_RELOAD_ACK', nonce: 'activate', workerId: 0 });
			await botReadyDone.promise;
			// RAW listeners see each replayed packet first, as they would at startup.
			expect(sequence).toEqual([
				'WORKER_SHARDS_CONNECTED',
				'RAW READY',
				'READY',
				'WORKER_READY',
				'RAW GUILDS_READY',
				'GUILDS_READY',
				'BOT_READY',
			]);
			await onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'active' } });
			expect(sequence.at(-1)).toBe('GUILD_UPDATE');

			await client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
			expect(posted).toContainEqual({ type: 'HOT_RELOAD_ACK', nonce: 'stop', workerId: 0 });
			const handled = sequence.length;
			await onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'stopped' } });
			expect(sequence).toHaveLength(handled);
			// Its own cache stays current in case it has to take events back.
			expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({ name: 'stopped' });

			// Resuming after a failed switch hands events back without replaying ready handlers.
			await client.handleManagerMessages({
				type: 'HOT_RELOAD_ACTIVATE',
				nonce: 'resume',
				botReady: false,
			});
			await onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'resumed' } });
			expect(sequence.slice(handled)).toEqual(['RAW GUILD_UPDATE', 'GUILD_UPDATE']);
		} finally {
			execute.mockRestore();
			runEvent.mockRestore();
			client.setWorkerData(workerData(false));
		}
	});

	test('a cancelled session handoff cannot stop the original worker after rollback', async () => {
		const { client, posted, onPacket } = workerClient({
			handleManagerMessages(message) {
				if (message.type === 'HOT_RELOAD_ACTIVATE') throw new Error('Hook rejected rollback');
			},
		});
		const logError = vi.spyOn(client.logger, 'error').mockImplementation(() => {});
		let release!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const executeEntered = Promise.withResolvers<void>();
		const execute = vi.spyOn(client.events, 'execute').mockImplementationOnce(() => {
			executeEntered.resolve();
			return gate;
		});
		execute.mockResolvedValue(undefined);
		const shardClosed = Promise.withResolvers<void>();
		const shard = {
			isReady: true,
			isOpen: true,
			data: { session_id: 'session-a', resume_seq: 42, resume_gateway_url: 'wss://resume.discord.gg' },
			close: vi.fn(() => shardClosed.resolve()),
			connectTransferredSession: vi.fn().mockResolvedValue(undefined),
		};
		try {
			client.setWorkerData(workerData(false));
			client.setServices({ cache: { adapter: new WorkerAdapter(client.workerData) } });
			client.shards.set(0, shard as never);
			const packet = { t: 'GUILD_UPDATE', d: { id: 'guild-1' } };
			const inFlight = onPacket(packet);
			await executeEntered.promise;
			const stop = {
				type: 'HOT_RELOAD_STOP',
				nonce: 'stop',
				sessionHandoff: { generation: 1, drainTimeout: 1000 },
			} as const;
			const stopping = client.handleManagerMessages(stop);
			await shardClosed.promise;
			await client.handleManagerMessages({
				type: 'HOT_RELOAD_ACTIVATE',
				nonce: 'rollback',
				botReady: false,
				cancelSessionHandoff: 1,
			});
			release();
			await Promise.all([inFlight, stopping]);
			await client.handleManagerMessages({ ...stop, nonce: 'late-stop' });
			await onPacket(packet);

			expect(logError).toHaveBeenCalledWith('Worker manager rollback observer failed', expect.any(Error));
			expect(shard.connectTransferredSession).toHaveBeenCalledOnce();
			expect(shard.close).toHaveBeenCalledOnce();
			expect(execute).toHaveBeenCalledTimes(2);
			expect(posted).toContainEqual(expect.objectContaining({ nonce: 'stop', error: expect.any(Object) }));
			expect(posted).toContainEqual(expect.objectContaining({ nonce: 'late-stop', error: expect.any(Object) }));
		} finally {
			release();
			logError.mockRestore();
			execute.mockRestore();
			client.shards.clear();
			client.setWorkerData(workerData(false));
		}
	});

	test('a resumed session waits for readiness before takeover and rejects replay overflow', async () => {
		for (const outcome of ['ready', 'overflow'] as const) {
			const { client, posted, onPacket } = workerClient();
			const sequence: string[] = [];
			const readyEntered = Promise.withResolvers<void>();
			let releaseReady!: () => void;
			const readyHeld = new Promise<void>(resolve => {
				releaseReady = resolve;
			});
			const runEvent = vi.spyOn(client.events, 'runEvent').mockImplementation(async name => {
				if (name === 'RAW') return;
				sequence.push(name);
				if (name === 'READY') {
					readyEntered.resolve();
					await readyHeld;
				}
			});
			let activating: Promise<void> | undefined;
			let failHandoff: ((error: Error) => void) | undefined;
			const shard = {
				isReady: true,
				isOpen: true,
				data: { session_id: 'standby', resume_seq: 1, resume_gateway_url: 'wss://resume.discord.gg' },
				options: {
					handlePayload: vi.fn((_shardId: number, packet: { t: string }) => {
						expect(posted).toContainEqual({ type: 'HOT_RELOAD_ACK', nonce: 'activate', workerId: 0 });
						sequence.push(`replayed ${packet.t}`);
					}),
				},
				end: vi.fn(),
				close: vi.fn((_code: number, reason: string) => failHandoff?.(new Error(reason))),
				commitTransferredSession: vi.fn(),
				async connectTransferredSession(onFailure: (error: Error) => void) {
					failHandoff = onFailure;
					shard.options.handlePayload(0, { t: 'MESSAGE_CREATE' });
					shard.options.handlePayload(0, { t: 'RESUMED' });
				},
			};
			try {
				client.setWorkerData(workerData(true));
				client.setServices({ cache: { adapter: new WorkerAdapter(client.workerData) } });
				client.shards.set(0, shard as never);
				await onPacket({ t: 'READY', d: { user: { id: '1', username: 'bot' }, application: { id: '2', flags: 0 } } });
				await client.handleManagerMessages({
					type: 'HOT_RELOAD_RESUME',
					nonce: 'resume',
					session: { session_id: 'original', resume_seq: 7, resume_gateway_url: 'wss://resume.discord.gg' },
				});

				activating = client.handleManagerMessages({ type: 'HOT_RELOAD_ACTIVATE', nonce: 'activate', botReady: false });
				await readyEntered.promise;
				expect(posted).not.toContainEqual(expect.objectContaining({ nonce: 'activate' }));
				expect(shard.commitTransferredSession).not.toHaveBeenCalled();
				expect(sequence).toEqual(['WORKER_SHARDS_CONNECTED', 'READY']);

				if (outcome === 'overflow') {
					const packet = { t: 'MESSAGE_CREATE' };
					for (let received = 0; received < 100_000; received++) shard.options.handlePayload(0, packet);
					await activating;
					expect(posted.at(-1)).toMatchObject({
						type: 'HOT_RELOAD_ACK',
						nonce: 'activate',
						error: { message: 'Session handoff could not replay' },
					});
					expect(shard.commitTransferredSession).not.toHaveBeenCalled();
					expect(sequence).toEqual(['WORKER_SHARDS_CONNECTED', 'READY']);
				} else {
					releaseReady();
					await activating;
					expect(shard.commitTransferredSession).toHaveBeenCalledOnce();
					expect(posted.at(-1)).toEqual({ type: 'HOT_RELOAD_ACK', nonce: 'activate', workerId: 0 });
					expect(sequence).toEqual(['WORKER_SHARDS_CONNECTED', 'READY', 'replayed MESSAGE_CREATE', 'replayed RESUMED']);
				}
			} finally {
				releaseReady();
				await activating;
				runEvent.mockRestore();
				client.shards.clear();
				client.setServices({ cache: { adapter: new MemoryAdapter() } });
				client.setWorkerData(workerData(false));
			}
		}
	});

	test('a failing ready collector is reported without aborting the resumed readiness replay', async () => {
		const { client, posted, onPacket } = workerClient();
		const sequence: string[] = [];
		const runEvent = vi.spyOn(client.events, 'runEvent').mockImplementation(async name => {
			if (name !== 'RAW') sequence.push(name);
		});
		const onFail = vi.fn();
		client.events.onFail = onFail;
		const error = new Error('ready collector failed');
		client.collectors.create({
			event: 'ready',
			filter() {
				throw error;
			},
			run() {},
		});
		const shard = {
			isReady: true,
			isOpen: true,
			data: { session_id: 'standby', resume_seq: 1, resume_gateway_url: 'wss://resume.discord.gg' },
			options: { handlePayload: vi.fn() },
			end: vi.fn(),
			close: vi.fn(),
			commitTransferredSession: vi.fn(),
			async connectTransferredSession() {
				shard.options.handlePayload(0, { t: 'RESUMED' });
			},
		};
		try {
			client.setWorkerData(workerData(true));
			client.setServices({ cache: { adapter: new WorkerAdapter(client.workerData) } });
			client.shards.set(0, shard as never);
			await onPacket({ t: 'READY', d: { user: { id: '1', username: 'bot' }, application: { id: '2', flags: 0 } } });
			await client.handleManagerMessages({
				type: 'HOT_RELOAD_RESUME',
				nonce: 'resume',
				session: { session_id: 'original', resume_seq: 7, resume_gateway_url: 'wss://resume.discord.gg' },
			});
			await client.handleManagerMessages({ type: 'HOT_RELOAD_ACTIVATE', nonce: 'activate', botReady: true });

			expect(posted.at(-1)).toEqual({ type: 'HOT_RELOAD_ACK', nonce: 'activate', workerId: 0 });
			expect(sequence).toEqual(['WORKER_SHARDS_CONNECTED', 'READY', 'BOT_READY']);
			expect(onFail).toHaveBeenCalledExactlyOnceWith('READY', error);
		} finally {
			runEvent.mockRestore();
			client.shards.clear();
			client.setServices({ cache: { adapter: new MemoryAdapter() } });
			client.setWorkerData(workerData(false));
		}
	});

	test('standby cache updates honor gateway interceptor rewrites and vetoes', async () => {
		const handled = vi.fn();
		const userHook = vi.fn();
		const { client } = workerClient({
			handlePayload: userHook,
			plugins: [
				{
					name: 'cache-transform',
					register(api) {
						api.gateway.onDispatch(packet => {
							if (packet.t !== 'GUILD_UPDATE') return packet;
							if (packet.d.name === 'veto') return null;
							return { ...packet, d: { ...packet.d, name: 'transformed' } };
						});
						api.events.onAny(handled);
					},
				},
			],
		});
		try {
			client.setWorkerData(workerData(true));
			const shard = client.createShard(0, { info: gatewayInfo(), compress: false });
			await shard.options.handlePayload(0, { t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'raw' } } as never);
			await shard.options.handlePayload(0, { t: 'GUILD_UPDATE', d: { id: 'guild-2', name: 'veto' } } as never);
			expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({ name: 'transformed' });
			expect(await client.cache.guilds?.raw('guild-2')).toBeUndefined();
			expect(userHook).not.toHaveBeenCalled();
			expect(handled).not.toHaveBeenCalled();
		} finally {
			client.setWorkerData(workerData(false));
		}
	});

	test('drains in-flight RAW listeners and late-starting work before ending shards', async () => {
		{
			const { client } = workerClient();
			const track = (work: Promise<unknown>) =>
				(client as unknown as { trackInFlight(work: Promise<unknown>): void }).trackInFlight(work);
			let releaseFirst!: () => void;
			let releaseLate!: () => void;
			const end = vi.fn();
			try {
				client.setWorkerData(workerData(false));
				client.shards.set(0, { end } as never);
				track(
					new Promise<void>(resolve => {
						releaseFirst = resolve;
					}),
				);
				const draining = client.handleManagerMessages({
					type: 'HOT_RELOAD_DRAIN',
					nonce: 'drain',
					drainTimeout: 60_000,
				});
				track(
					new Promise<void>(resolve => {
						releaseLate = resolve;
					}),
				);
				releaseFirst();
				await new Promise(resolve => setImmediate(resolve));
				expect(end).not.toHaveBeenCalled();

				releaseLate();
				await draining;
				expect(end).toHaveBeenCalledOnce();
			} finally {
				releaseFirst?.();
				releaseLate?.();
				client.shards.clear();
				client.setWorkerData(workerData(false));
			}
		}

		const { client, onPacket } = workerClient();
		let release!: () => void;
		const execute = vi.spyOn(client.events, 'execute').mockResolvedValue(undefined);
		const runEvent = vi.spyOn(client.events, 'runEvent').mockImplementation(name =>
			name === 'RAW'
				? new Promise<void>(resolve => {
						release = resolve;
					})
				: Promise.resolve(),
		);
		const end = vi.fn();
		try {
			client.setWorkerData(workerData(false));
			client.shards.set(0, { end } as never);
			await onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'busy' } });

			await client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
			const draining = client.handleManagerMessages({ type: 'HOT_RELOAD_DRAIN', nonce: 'drain', drainTimeout: 60_000 });
			await new Promise(resolve => setImmediate(resolve));
			expect(end).not.toHaveBeenCalled();

			release();
			await draining;
			expect(end).toHaveBeenCalledOnce();
		} finally {
			release?.();
			execute.mockRestore();
			runEvent.mockRestore();
			client.shards.clear();
			client.setWorkerData(workerData(false));
		}
	});

	test('drains the user hook before plugin teardown and tolerates teardown failures', async () => {
		for (const failTeardown of [false, true]) {
			let release!: () => void;
			const order: string[] = [];
			const { client } = workerClient({
				getRC: async () => ({ token: 'header.payload.signature', locations: { base: '' } }),
				plugins: [
					{
						name: 'retirement',
						teardown() {
							order.push('teardown');
							if (failTeardown) throw new Error('teardown failed');
						},
					},
				],
				async handlePayload() {
					await new Promise<void>(resolve => {
						release = resolve;
					});
					order.push('handled');
				},
			});
			const execute = vi.spyOn(client.events, 'execute').mockResolvedValue(undefined);
			const end = vi.fn(() => {
				order.push('end');
			});
			const logged = vi.spyOn(client.logger, 'error').mockImplementation(() => undefined);
			try {
				client.setWorkerData(workerData(false));
				await BaseClient.prototype.start.call(client);
				const shard = client.createShard(0, { info: gatewayInfo(), compress: false, properties: {} as never });
				client.shards.set(0, { end } as never);
				const delivery = shard.options.handlePayload(0, {
					t: 'GUILD_UPDATE',
					d: { id: 'guild-1', name: 'x' },
				} as never);

				await client.handleManagerMessages({ type: 'HOT_RELOAD_STOP', nonce: 'stop' });
				const draining = client.handleManagerMessages({
					type: 'HOT_RELOAD_DRAIN',
					nonce: 'drain',
					drainTimeout: 60_000,
				});
				await new Promise(resolve => setImmediate(resolve));
				expect(end).not.toHaveBeenCalled();

				release();
				await Promise.all([delivery, draining]);
				expect(end).toHaveBeenCalledOnce();
				expect(order).toEqual(['handled', 'teardown', 'end']);
				expect(logged).toHaveBeenCalledTimes(failTeardown ? 1 : 0);
			} finally {
				release?.();
				execute.mockRestore();
				logged.mockRestore();
				client.shards.clear();
				client.setWorkerData(workerData(false));
			}
		}
	});

	test('requestHotReload reports progress and settles with the manager answer', async () => {
		const { client, posted } = workerClient();
		try {
			client.setWorkerData(workerData(false));
			const progress: string[] = [];
			const reload = client.requestHotReload({ workerIds: [0], onProgress: event => progress.push(event.stage) });
			const request = posted.find(body => body.type === 'HOT_RELOAD_REQUEST')!;
			expect(request).toMatchObject({ workerId: 0, options: { workerIds: [0] } });

			await client.handleManagerMessages({
				type: 'HOT_RELOAD_PROGRESS',
				nonce: request.nonce,
				progress: { workerId: 0, stage: 'spawning' },
			});
			const result = { workers: [{ workerId: 0, ok: true, ms: 5 }] };
			await client.handleManagerMessages({ type: 'HOT_RELOAD_RESULT', nonce: request.nonce, result });
			await expect(reload).resolves.toEqual(result);
			expect(progress).toEqual(['spawning']);

			const rejected = client.requestHotReload();
			const second = posted.filter(body => body.type === 'HOT_RELOAD_REQUEST').at(-1)!;
			await client.handleManagerMessages({
				type: 'HOT_RELOAD_RESULT',
				nonce: second.nonce,
				error: serializeWorkerError(new SeyfertError('HOT_RELOAD_IN_PROGRESS')),
			});
			await expect(rejected).rejects.toSatisfy(error => SeyfertError.is(error, 'HOT_RELOAD_IN_PROGRESS'));
		} finally {
			client.setWorkerData(workerData(false));
		}
	});
});

describe('worker readiness', () => {
	/** A worker with two shards whose readiness the test sets, as their sockets would. */
	function readinessWorker(hotReload = false) {
		const posted: FakeMessage[] = [];
		const client = new WorkerClient({ postMessage: body => void posted.push(body as FakeMessage) });
		client.setWorkerData({ ...gatewayWorkerData(), shards: [0, 1], totalShards: 2, hotReload });
		const shards = [0, 1].map(id => {
			const shard = client.createShard(id, { info: { ...gatewayInfo(), shards: 2 }, compress: false });
			client.shards.set(id, shard);
			return shard;
		});
		const runEvent = vi.spyOn(client.events, 'runEvent');
		const dispatch = (shardId: number, t: string, d: object = {}) =>
			(client as unknown as { onPacket(packet: object, shardId: number): Promise<unknown> }).onPacket(
				{ op: 0, s: 1, t, d },
				shardId,
			);
		const ready = (shardId: number) => {
			shards[shardId]!.data.session_id = `session-${shardId}`;
			return dispatch(shardId, 'READY', readyPacket(shardId, 2).d);
		};
		const sent = (type: string) => posted.filter(body => body.type === type).length;
		const ran = (event: string) => runEvent.mock.calls.filter(([name]) => name === event).length;
		const restore = () => {
			runEvent.mockRestore();
			client.shards.clear();
			client.setWorkerData(gatewayWorkerData());
		};
		return { client, shards, dispatch, ready, sent, ran, restore };
	}

	test('a shard resuming while the last one loads its guilds still reports the worker ready once', async () => {
		for (const hotReload of [false, true]) {
			const { shards, dispatch, ready, sent, ran, restore } = readinessWorker(hotReload);
			try {
				await ready(0);
				shards[0]!.isReady = true;
				await dispatch(0, 'GUILDS_READY');
				// Shard 0 reconnects (op 7) and is resuming when shard 1 finishes loading its guilds.
				shards[0]!.isReady = false;
				await ready(1);
				shards[1]!.isReady = true;
				await dispatch(1, 'GUILDS_READY');
				expect(sent('WORKER_READY')).toBe(0);

				shards[0]!.isReady = true;
				await dispatch(0, 'RESUMED');
				await dispatch(1, 'RESUMED');
				expect(sent('WORKER_READY'), hotReload ? 'standby' : 'active').toBe(1);
				// A standby replacement records the handler for activation instead of running it.
				expect(ran('WORKER_READY')).toBe(hotReload ? 0 : 1);
			} finally {
				restore();
			}
		}
	});

	test('a worker reports its readiness once per process, even after its shards re-identify', async () => {
		const { client, shards, dispatch, ready, sent, ran, restore } = readinessWorker();
		try {
			await ready(0);
			await ready(1);
			for (const shard of shards) shard.isReady = true;
			await Promise.all([dispatch(0, 'GUILDS_READY'), dispatch(1, 'GUILDS_READY')]);
			// Shard 0 re-identifies (op 9) and loads its guilds again.
			await ready(0);
			await dispatch(0, 'GUILDS_READY');

			expect([sent('WORKER_SHARDS_CONNECTED'), ran('WORKER_SHARDS_CONNECTED')]).toEqual([1, 1]);
			expect([sent('WORKER_READY'), ran('WORKER_READY')]).toEqual([1, 1]);
			await client.handleManagerMessages({ type: 'BOT_READY' });
			await client.handleManagerMessages({ type: 'BOT_READY' });
			expect(ran('BOT_READY')).toBe(1);
		} finally {
			restore();
		}
	});

	test('a hot reload replacement runs botReady once, whether replayed on activation or sent later', async () => {
		const { client, shards, dispatch, ready, sent, ran, restore } = readinessWorker(true);
		try {
			await ready(0);
			await ready(1);
			for (const shard of shards) shard.isReady = true;
			await dispatch(0, 'GUILDS_READY');
			await dispatch(1, 'GUILDS_READY');
			expect(sent('WORKER_READY')).toBe(1);

			await client.handleManagerMessages({ type: 'HOT_RELOAD_ACTIVATE', nonce: 'activate', botReady: true });
			await vi.waitFor(() => expect(ran('BOT_READY')).toBe(1));
			await client.handleManagerMessages({ type: 'BOT_READY' });
			expect([ran('WORKER_SHARDS_CONNECTED'), ran('WORKER_READY'), ran('BOT_READY')]).toEqual([1, 1, 1]);
		} finally {
			restore();
		}
	});

	test('the manager sends BOT_READY to worker 0 once per worker 0 process', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let hungWorker: number | undefined;
		const harness = hotReloadHarness({
			workers: 2,
			heartbeaterInterval: 1_000,
			behavior: workerId => ({ hung: hungWorker === workerId }),
		});
		const botReadyTo = (key: string) => harness.replies.get(key)?.filter(body => body.type === 'BOT_READY').length ?? 0;
		const settle = async () => {
			for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve));
		};
		try {
			await harness.start();
			expect([botReadyTo('0:0'), botReadyTo('1:0')]).toEqual([1, 0]);

			// Readiness repeated by the same processes, as a worker that re-identifies used to report it.
			harness.send(1, 0, { type: 'WORKER_READY' });
			harness.send(0, 0, { type: 'WORKER_READY' });
			await settle();
			expect([botReadyTo('0:0'), botReadyTo('1:0')]).toEqual([1, 0]);

			if (harness.manager.options.mode !== 'custom') throw new Error('Expected custom mode');
			const adapter = harness.manager.options.adapter;
			const spawn = adapter.spawn.bind(adapter);
			adapter.spawn = (workerData, env) => {
				hungWorker = undefined;
				return spawn(workerData, env);
			};
			// Worker 0 stops answering heartbeats and is replaced by a new process, which runs botReady too.
			hungWorker = 0;
			await vi.advanceTimersByTimeAsync(2_000);
			await harness.waitUntil(() => harness.log.includes('terminate 0:0'));
			await harness.waitUntil(
				() => (harness.replies.get('0:0')?.filter(body => body.type === 'ALLOW_CONNECT').length ?? 0) === 2,
			);
			await settle();
			expect([botReadyTo('0:0'), botReadyTo('1:0')]).toEqual([2, 0]);
		} finally {
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});
});

function gatewayWorkerData() {
	return {
		intents: 0,
		token: 'token',
		path: '',
		shards: [0],
		totalShards: 1,
		totalWorkers: 1,
		mode: 'custom' as const,
		workerId: 0,
		debug: false,
		workerProxy: false,
		info: gatewayInfo(),
		compress: false,
		resharding: false,
	};
}

function gatewayInfo() {
	return {
		shards: 1,
		url: 'wss://gateway.discord.gg',
		session_start_limit: {
			total: 1,
			remaining: 1,
			reset_after: 0,
			max_concurrency: 1,
		},
	};
}
