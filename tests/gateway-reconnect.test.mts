import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { Logger } from '../src/common';
import { GatewayDispatchEvents, GatewayOpcodes } from '../src/types';
import { Shard } from '../src/websocket/discord/shard';
import { ShardManager } from '../src/websocket/discord/sharder';
import { type ShardOptions, ShardSocketCloseCodes } from '../src/websocket/discord/shared';

async function flushMicrotasks(turns = 4) {
	for (let i = 0; i < turns; i++) await Promise.resolve();
}

describe('gateway reconnect stability', () => {
	let httpsRequestImpl: (...args: unknown[]) => unknown = () => {
		throw new Error('Unexpected https.request call');
	};
	let SeyfertWebSocketClass: typeof import('../src/websocket/discord/socket/custom').SeyfertWebSocket;

	beforeAll(async () => {
		vi.resetModules();
		vi.doMock('node:https', () => ({
			request: (...args: unknown[]) => httpsRequestImpl(...args),
		}));
		({ SeyfertWebSocket: SeyfertWebSocketClass } = await import('../src/websocket/discord/socket/custom'));
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	afterAll(() => {
		vi.doUnmock('node:https');
		vi.resetModules();
	});

	test('disconnect closes sockets that are still handshaking', () => {
		const shard = new Shard(0, {
			token: 'token',
			intents: 0,
			info: {
				url: 'wss://gateway.discord.gg',
				shards: 1,
				session_start_limit: {
					total: 1,
					remaining: 1,
					reset_after: 0,
					max_concurrency: 1,
				},
			},
			handlePayload: vi.fn(),
		} as unknown as ShardOptions);
		const close = vi.fn();

		shard.websocket = {
			close,
			ping: vi.fn().mockResolvedValue(0),
			readyState: 2,
			send: vi.fn(),
		} as any;

		shard.disconnect(ShardSocketCloseCodes.Reconnect);

		expect(close).toHaveBeenCalledWith(ShardSocketCloseCodes.Reconnect, 'Shard down request');
	});

	test('aborts pending handshakes on close and destroys invalid upgrades once', async () => {
		const destroy = vi.fn();
		httpsRequestImpl = vi.fn(() => {
			const req = new EventEmitter() as EventEmitter & {
				destroy: typeof destroy;
				end: ReturnType<typeof vi.fn>;
			};
			req.destroy = destroy;
			req.end = vi.fn();
			return req;
		});

		const pending = new SeyfertWebSocketClass('wss://gateway.discord.gg/?v=10');
		const pendingClose = vi.fn();
		pending.onclose = pendingClose;
		pending.close(ShardSocketCloseCodes.Reconnect, 'Shard down request');
		expect(destroy).toHaveBeenCalledTimes(1);
		expect(pendingClose).toHaveBeenCalledWith({
			code: ShardSocketCloseCodes.Reconnect,
			reason: 'Shard down request',
		});

		const request = new EventEmitter() as EventEmitter & { end: ReturnType<typeof vi.fn> };
		request.end = vi.fn();
		httpsRequestImpl = () => request;

		const socket = new SeyfertWebSocketClass('wss://gateway.discord.gg/?v=10');
		const onerror = vi.fn();
		const onclose = vi.fn();
		socket.onerror = onerror;
		socket.onclose = onclose;
		const transport = { destroy: vi.fn(), end: vi.fn((done: () => void) => done()) };

		request.emit('upgrade', { headers: { 'sec-websocket-accept': 'invalid' } }, transport);
		await Promise.resolve();

		expect(transport.destroy).toHaveBeenCalledOnce();
		expect(onerror).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_SEC_WEBSOCKET_ACCEPT_HEADER' }));
		expect(onclose).toHaveBeenCalledWith({ code: 1006, reason: onerror.mock.calls[0][0].message });
		socket.close(1006, 'already closed');
		expect(onclose).toHaveBeenCalledOnce();
	});

	test('transient handshake errors retry before surfacing a close', async () => {
		vi.useFakeTimers();
		const request = vi.fn(() => {
			const req = new EventEmitter() as EventEmitter & {
				destroy: ReturnType<typeof vi.fn>;
				end: () => void;
			};
			req.destroy = vi.fn();
			req.end = () => {
				queueMicrotask(() => {
					req.emit('error', new Error(`boom-${request.mock.calls.length}`));
				});
			};
			return req;
		});
		httpsRequestImpl = request;

		const socket = new SeyfertWebSocketClass('wss://gateway.discord.gg/?v=10');
		const onclose = vi.fn();
		const onerror = vi.fn();
		socket.onclose = onclose;
		socket.onerror = onerror;

		await Promise.resolve();
		for (let i = 0; i < 5; i++) {
			await vi.advanceTimersByTimeAsync(500);
		}

		expect(request).toHaveBeenCalledTimes(6);
		expect(onerror).toHaveBeenCalledTimes(1);
		expect(onclose).toHaveBeenCalledTimes(1);
		expect(onclose).toHaveBeenCalledWith({
			code: 1006,
			reason: 'boom-6',
		});
	});
});

type CloseEvent = {
	code: number;
	reason: string;
};

class FakeBaseSocket {
	static instances: FakeBaseSocket[] = [];
	static instanceWaiters: Array<{ count: number; resolve: () => void }> = [];

	readyState = 0;
	sent: unknown[] = [];
	private sendWaiters: Array<{ count: number; resolve: () => void }> = [];
	onopen = () => {};
	onmessage = (_event: { data: string | Buffer }) => {};
	onclose = (_event: CloseEvent) => {};
	onerror = (_error: unknown) => {};

	close = vi.fn((_code: number, _reason: string) => {
		this.readyState = 3;
	});

	send = vi.fn((data: string) => {
		this.sent.push(JSON.parse(data));
		this.notifySendWaiters();
	});

	ping = vi.fn(async () => 0);

	constructor(
		_kind: 'ws' | 'bun',
		readonly url: string,
	) {
		FakeBaseSocket.instances.push(this);
		FakeBaseSocket.notifyInstanceWaiters();
	}

	static waitForInstances(count: number) {
		if (FakeBaseSocket.instances.length >= count) return Promise.resolve();
		return new Promise<void>(resolve => {
			FakeBaseSocket.instanceWaiters.push({ count, resolve });
		});
	}

	private static notifyInstanceWaiters() {
		const remaining: typeof FakeBaseSocket.instanceWaiters = [];
		for (const waiter of FakeBaseSocket.instanceWaiters) {
			if (FakeBaseSocket.instances.length >= waiter.count) waiter.resolve();
			else remaining.push(waiter);
		}
		FakeBaseSocket.instanceWaiters = remaining;
	}

	waitForSent(count: number) {
		if (this.sent.length >= count) return Promise.resolve();
		return new Promise<void>(resolve => {
			this.sendWaiters.push({ count, resolve });
		});
	}

	private notifySendWaiters() {
		const remaining: typeof this.sendWaiters = [];
		for (const waiter of this.sendWaiters) {
			if (this.sent.length >= waiter.count) waiter.resolve();
			else remaining.push(waiter);
		}
		this.sendWaiters = remaining;
	}

	open() {
		this.readyState = 1;
		this.onopen();
	}

	message(packet: unknown) {
		this.onmessage({ data: JSON.stringify(packet) });
	}

	remoteClose(event: CloseEvent) {
		this.readyState = 3;
		this.onclose(Object.create(event) as CloseEvent);
	}
}

function gatewayInfo() {
	return {
		url: 'wss://gateway.discord.gg',
		shards: 1,
		session_start_limit: {
			total: 1,
			remaining: 1,
			reset_after: 0,
			max_concurrency: 1,
		},
	};
}

function createOptions(overrides: Partial<ShardOptions> = {}): ShardOptions {
	return {
		token: 'token',
		intents: 0,
		compress: false,
		info: gatewayInfo(),
		handlePayload: vi.fn(),
		...overrides,
	} as ShardOptions;
}

function hello(heartbeatInterval = 1_000) {
	return {
		op: GatewayOpcodes.Hello,
		d: { heartbeat_interval: heartbeatInterval },
		s: null,
		t: null,
	};
}

function gatewayPacket(op: GatewayOpcodes, data: unknown = null) {
	return { op, d: data, s: null, t: null };
}

function ready(sequence = 1, sessionId = 'session-b') {
	return {
		op: GatewayOpcodes.Dispatch,
		t: GatewayDispatchEvents.Ready,
		s: sequence,
		d: {
			guilds: [],
			resume_gateway_url: 'wss://resume-b.discord.gg',
			session_id: sessionId,
		},
	};
}

describe('gateway reconnect lifecycle', () => {
	let LifecycleShard: typeof Shard;
	let LifecycleShardManager: typeof ShardManager;

	beforeAll(async () => {
		vi.resetModules();
		vi.doMock('../src/websocket/discord/basesocket', () => ({ BaseSocket: FakeBaseSocket }));
		({ Shard: LifecycleShard } = await import('../src/websocket/discord/shard'));
		({ ShardManager: LifecycleShardManager } = await import('../src/websocket/discord/sharder'));
	});

	function createManager(
		shards: number,
		maxConcurrency: number,
		handlePayload: ConstructorParameters<typeof ShardManager>[0]['handlePayload'] = vi.fn(),
	) {
		return new LifecycleShardManager({
			token: 'token',
			intents: 0,
			info: {
				url: 'wss://gateway.discord.gg',
				shards,
				session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: maxConcurrency },
			},
			handlePayload,
			resharding: { getInfo: vi.fn(), interval: 0, percentage: 0 },
		});
	}

	afterEach(() => {
		vi.clearAllTimers();
		vi.restoreAllMocks();
		vi.useRealTimers();
		FakeBaseSocket.instances.length = 0;
		FakeBaseSocket.instanceWaiters.length = 0;
	});

	afterAll(() => {
		vi.doUnmock('../src/websocket/discord/basesocket');
		vi.resetModules();
	});

	async function createConnectedShard(overrides: Partial<ShardOptions> = {}) {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const shard = new LifecycleShard(0, createOptions(overrides));
		shard.connectTimeout.wait = vi.fn().mockResolvedValue(true);
		await shard.connect();
		const socket = FakeBaseSocket.instances.at(-1)!;
		return { shard, socket };
	}

	test('a missed heartbeat ACK replaces the zombied connection after the transport stops being open', async () => {
		vi.useFakeTimers();
		const { shard, socket } = await createConnectedShard({ reconnectTimeout: 60_000 });
		vi.mocked(Math.random).mockReturnValue(0);
		socket.open();
		socket.message(hello());
		await vi.advanceTimersByTimeAsync(0);

		expect(shard.heart.ack).toBe(false);
		socket.readyState = 2;
		await vi.advanceTimersByTimeAsync(1_000);

		expect(socket.close).toHaveBeenCalledWith(
			ShardSocketCloseCodes.ZombiedConnection,
			'Heartbeat ACK was not received before the next interval',
		);
		expect(FakeBaseSocket.instances).toHaveLength(2);
	});

	test('latency keeps the last measured round trip while the next heartbeat is in flight', async () => {
		vi.useFakeTimers();
		const { shard, socket } = await createConnectedShard();
		vi.mocked(Math.random).mockReturnValue(0);
		socket.open();
		socket.message(hello());
		await vi.advanceTimersByTimeAsync(80);
		expect(shard.latency).toBe(Number.POSITIVE_INFINITY);
		socket.message(gatewayPacket(GatewayOpcodes.HeartbeatAck));
		expect(shard.latency).toBe(80);

		await vi.advanceTimersByTimeAsync(920);
		expect(shard.heart.ack).toBe(false);
		expect(shard.latency).toBe(80);

		await vi.advanceTimersByTimeAsync(120);
		socket.message(gatewayPacket(GatewayOpcodes.HeartbeatAck));
		expect(shard.latency).toBe(120);
	});

	test('Opcode 7 opens a replacement immediately and resumes only after its HELLO', async () => {
		vi.useFakeTimers();
		const { shard, socket: first } = await createConnectedShard({ reconnectTimeout: 60_000 });
		shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};
		first.open();
		first.message(gatewayPacket(GatewayOpcodes.Reconnect));
		await FakeBaseSocket.waitForInstances(2);

		expect(first.close).toHaveBeenCalledWith(ShardSocketCloseCodes.Reconnect, 'Discord requested a reconnect');
		expect(first.sent).toEqual([]);

		const second = FakeBaseSocket.instances[1]!;
		second.open();
		second.message(hello());
		await second.waitForSent(1);

		expect(first.sent).toEqual([]);
		expect(second.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Resume })]);
	});

	test('a transferred session preserves its cursor and reports rejection without identifying', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const shard = new LifecycleShard(0, createOptions());
		const onFailure = vi.fn();
		const wait = vi.spyOn(shard.connectTimeout, 'wait');
		shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};

		await shard.connectTransferredSession(onFailure);
		const socket = FakeBaseSocket.instances[0]!;
		socket.open();
		socket.message({ op: GatewayOpcodes.HeartbeatAck });
		socket.message(hello());
		await socket.waitForSent(1);

		expect(wait).not.toHaveBeenCalled();
		expect(socket.sent).toEqual([
			expect.objectContaining({
				op: GatewayOpcodes.Resume,
				d: expect.objectContaining({ seq: 42, session_id: 'session-a' }),
			}),
		]);
		socket.message(gatewayPacket(GatewayOpcodes.InvalidSession, false));
		expect(onFailure).toHaveBeenCalledOnce();
		expect(FakeBaseSocket.instances).toHaveLength(1);
		expect(shard.data.resume_seq).toBe(42);
	});

	test('Opcode 7 before HELLO bypasses the per-shard connection delay', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const shard = new LifecycleShard(0, createOptions());
		const wait = vi.spyOn(shard.connectTimeout, 'wait');
		await shard.connect();
		const first = FakeBaseSocket.instances[0]!;
		first.open();

		first.message(gatewayPacket(GatewayOpcodes.Reconnect));
		await FakeBaseSocket.waitForInstances(2);
		expect(wait).toHaveBeenCalledOnce();
	});

	test('a connection timeout discards the failed resume session before retrying', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const shard = new LifecycleShard(
			0,
			createOptions({
				connectionTimeout: 30_000,
				reconnectTimeout: 10_000,
			}),
		);
		shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://dead-edge.discord.gg',
			session_id: 'session-a',
		};
		shard.pendingGuilds = new Set(['guild']);
		shard.connectTimeout.wait = vi.fn().mockResolvedValue(true);

		await shard.connect();
		const first = FakeBaseSocket.instances[0]!;
		expect(new URL(first.url).hostname).toBe('dead-edge.discord.gg');

		await vi.advanceTimersByTimeAsync(30_000);
		expect(first.close).toHaveBeenCalledWith(ShardSocketCloseCodes.Timeout, 'Gateway connection timed out');
		expect(shard.data.resume_seq).toBeNull();
		expect(shard.data.resume_gateway_url).toBeUndefined();
		expect(shard.data.session_id).toBeUndefined();
		expect(shard.pendingGuilds).toBeUndefined();

		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeBaseSocket.instances).toHaveLength(2);
		expect(new URL(FakeBaseSocket.instances[1]!.url).hostname).toBe('gateway.discord.gg');
	});

	test('a 1006 creates one replacement after the configured backoff and resumes', async () => {
		vi.useFakeTimers();
		const onShardDisconnect = vi.fn();
		const { shard, socket: first } = await createConnectedShard({ reconnectTimeout: 1_000, onShardDisconnect });
		shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};
		first.open();
		first.remoteClose({ code: 1006, reason: 'connection reset' });
		first.remoteClose({ code: 1006, reason: 'duplicate close callback' });

		expect(FakeBaseSocket.instances).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(FakeBaseSocket.instances).toHaveLength(2);

		const second = FakeBaseSocket.instances[1]!;
		expect(new URL(second.url).hostname).toBe('resume.discord.gg');
		second.open();
		second.message(hello());
		await second.waitForSent(1);

		expect(second.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Resume })]);
		expect(onShardDisconnect).toHaveBeenCalledOnce();
		expect(onShardDisconnect).toHaveBeenCalledWith({
			shardId: 0,
			code: 1006,
			reason: 'connection reset',
		});
	});

	test('a stale authentication cannot be sent after its socket is replaced', async () => {
		vi.useFakeTimers();
		const { shard, socket: first } = await createConnectedShard();
		shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};
		let release!: () => void;
		const acquire = vi
			.spyOn(shard.bucket, 'acquire')
			.mockImplementationOnce(() => new Promise<void>(resolve => (release = resolve)))
			.mockResolvedValue(undefined);
		first.open();
		const staleAuthentication = shard.resume();
		await flushMicrotasks();
		expect(acquire).toHaveBeenCalledOnce();

		first.message(gatewayPacket(GatewayOpcodes.Reconnect));
		await FakeBaseSocket.waitForInstances(2);
		release();
		await flushMicrotasks();
		expect(shard.offlineSendQueue).toHaveLength(1);

		const second = FakeBaseSocket.instances[1]!;
		second.open();
		second.message(hello());
		await second.waitForSent(1);
		second.message(ready(42));
		await staleAuthentication;

		expect(first.sent).toEqual([]);
		expect(second.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Resume })]);
	});

	test('Opcode 9 reconnects before authenticating and preserves only resumable sessions', async () => {
		vi.useFakeTimers();
		const resumable = await createConnectedShard();
		resumable.shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};
		resumable.socket.open();
		resumable.socket.message(gatewayPacket(GatewayOpcodes.InvalidSession, true));
		await FakeBaseSocket.waitForInstances(2);
		const resumedSocket = FakeBaseSocket.instances[1]!;
		resumedSocket.open();
		resumedSocket.message(hello());
		await resumedSocket.waitForSent(1);
		expect(resumedSocket.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Resume })]);

		FakeBaseSocket.instances.length = 0;
		const nonResumable = await createConnectedShard();
		nonResumable.shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};
		nonResumable.shard.pendingGuilds = new Set(['guild']);
		nonResumable.socket.open();
		nonResumable.socket.message(gatewayPacket(GatewayOpcodes.InvalidSession, false));
		await FakeBaseSocket.waitForInstances(2);
		expect(nonResumable.shard.data.resume_seq).toBeNull();
		expect(nonResumable.shard.data.resume_gateway_url).toBeUndefined();
		expect(nonResumable.shard.data.session_id).toBeUndefined();
		expect(nonResumable.shard.pendingGuilds).toBeUndefined();
		const identifiedSocket = FakeBaseSocket.instances[1]!;
		identifiedSocket.open();
		identifiedSocket.message(hello());
		await identifiedSocket.waitForSent(1);
		expect(identifiedSocket.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Identify })]);
	});

	test('late callbacks from a replaced socket cannot mutate the active lifecycle', async () => {
		vi.useFakeTimers();
		const handlePayload = vi.fn();
		const onShardDisconnect = vi.fn();
		const onShardReconnect = vi.fn();
		const { shard, socket: first } = await createConnectedShard({
			handlePayload,
			onShardDisconnect,
			onShardReconnect,
		});
		first.open();
		first.message(gatewayPacket(GatewayOpcodes.Reconnect));
		await FakeBaseSocket.waitForInstances(2);

		const second = FakeBaseSocket.instances[1]!;
		second.open();
		second.message(hello());
		await second.waitForSent(1);
		second.message(ready(42));
		const payloadCalls = handlePayload.mock.calls.length;
		const reconnectCalls = onShardReconnect.mock.calls.length;
		const disconnectCalls = onShardDisconnect.mock.calls.length;

		first.open();
		first.message(ready(999, 'stale-session'));
		first.remoteClose({ code: 1006, reason: 'stale EOF' });

		expect(shard.websocket).toBe(second);
		expect(shard.data.resume_seq).toBe(42);
		expect(shard.data.session_id).toBe('session-b');
		expect(shard.isReady).toBe(true);
		expect(FakeBaseSocket.instances).toHaveLength(2);
		expect(handlePayload).toHaveBeenCalledTimes(payloadCalls);
		expect(onShardReconnect).toHaveBeenCalledTimes(reconnectCalls);
		expect(onShardDisconnect).toHaveBeenCalledTimes(disconnectCalls);
	});

	test('disconnect and close cancel a connection that is still waiting to start', async () => {
		for (const cancel of [
			(shard: Shard) => shard.disconnect(),
			(shard: Shard) => shard.close(ShardSocketCloseCodes.Shutdown, 'manual close'),
		]) {
			const shard = new LifecycleShard(0, createOptions());
			let release!: (value: boolean) => void;
			shard.connectTimeout.wait = vi.fn(
				() =>
					new Promise<boolean>(resolve => {
						release = resolve;
					}),
			);

			const connecting = shard.connect();
			cancel(shard);
			release(true);
			await connecting;

			expect(FakeBaseSocket.instances).toEqual([]);
			expect(shard.websocket).toBeNull();
		}
	});

	test('canceling a reconnect backoff or queued connect preserves future connections', async () => {
		vi.useFakeTimers();
		{
			const { shard, socket } = await createConnectedShard({ reconnectTimeout: 1_000 });
			socket.open();

			const canceledReconnect = shard.reconnect();
			shard.disconnect();
			const replacementReconnect = shard.reconnect();
			await vi.advanceTimersByTimeAsync(1_000);
			await Promise.all([canceledReconnect, replacementReconnect]);

			expect(FakeBaseSocket.instances).toHaveLength(2);
		}

		FakeBaseSocket.instances.length = 0;
		{
			const { shard, socket: first } = await createConnectedShard({ reconnectTimeout: 1_000 });
			first.open();
			first.remoteClose({ code: 1006, reason: 'connection reset' });

			let release!: (value: boolean) => void;
			shard.connectTimeout.wait = vi.fn(
				() =>
					new Promise<boolean>(resolve => {
						release = resolve;
					}),
			);
			const queuedConnect = shard.connect();
			await vi.advanceTimersByTimeAsync(1_000);
			shard.disconnect(ShardSocketCloseCodes.Resharding);
			release(true);
			await queuedConnect;

			shard.connectTimeout.wait = vi.fn().mockResolvedValue(true);
			await shard.connect();
			expect(FakeBaseSocket.instances).toHaveLength(2);
		}
	});

	test('a direct connect supersedes an older reconnect single-flight', async () => {
		vi.useFakeTimers();
		const { shard, socket: first } = await createConnectedShard({ reconnectTimeout: 10_000 });
		first.open();
		first.remoteClose({ code: 1006, reason: 'first reset' });

		await shard.connect();
		const second = FakeBaseSocket.instances[1]!;
		second.open();
		second.remoteClose({ code: 1006, reason: 'second reset' });

		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeBaseSocket.instances).toHaveLength(3);
	});

	test('public local close finalizes once and preserves socket ownership if transport close throws', async () => {
		{
			const onShardDisconnect = vi.fn();
			const { shard, socket } = await createConnectedShard({ reconnectTimeout: 0, onShardDisconnect });
			socket.close.mockImplementationOnce(() => {
				throw new RangeError('invalid close frame');
			});
			socket.open();

			await expect(shard.reconnect()).rejects.toThrow('invalid close frame');
			expect(shard.websocket).toBe(socket);
			expect(shard.isOpen).toBe(true);
			expect(FakeBaseSocket.instances).toHaveLength(1);
			expect(onShardDisconnect).not.toHaveBeenCalled();
		}

		FakeBaseSocket.instances.length = 0;
		{
			const onShardDisconnect = vi.fn();
			const { shard, socket } = await createConnectedShard({ onShardDisconnect });
			socket.close.mockImplementationOnce((code, reason) => {
				socket.readyState = 3;
				socket.onclose({ code, reason });
			});
			socket.open();

			shard.close(ShardSocketCloseCodes.Reconnect, 'manual reconnect');
			await flushMicrotasks();
			expect(onShardDisconnect).toHaveBeenCalledOnce();
			socket.remoteClose({ code: ShardSocketCloseCodes.Reconnect, reason: 'manual reconnect' });

			expect(socket.close).toHaveBeenCalledWith(ShardSocketCloseCodes.Reconnect, 'manual reconnect');
			expect(onShardDisconnect).toHaveBeenCalledOnce();
			expect(onShardDisconnect).toHaveBeenCalledWith({
				shardId: 0,
				code: ShardSocketCloseCodes.Reconnect,
				reason: 'manual reconnect',
			});
		}

		FakeBaseSocket.instances.length = 0;
		{
			const { shard, socket } = await createConnectedShard({ reconnectTimeout: 0 });
			shard.data = {
				resume_seq: 42,
				resume_gateway_url: 'wss://resume.discord.gg',
				session_id: 'session-a',
			};
			shard.pendingGuilds = new Set(['guild']);
			socket.open();

			shard.close(1000, 'public policy close');
			await FakeBaseSocket.waitForInstances(2);
			expect(shard.data.resume_seq).toBeNull();
			expect(shard.data.resume_gateway_url).toBeUndefined();
			expect(shard.data.session_id).toBeUndefined();
			expect(shard.pendingGuilds).toBeUndefined();
		}
	});

	test('a failed close preserves connection ownership while the socket is handshaking', async () => {
		const { shard, socket } = await createConnectedShard();
		socket.close.mockImplementationOnce(() => {
			throw new RangeError('invalid close frame');
		});

		expect(() => shard.close(ShardSocketCloseCodes.Reconnect, 'failed handshake close')).toThrow('invalid close frame');
		await shard.connect();

		expect(FakeBaseSocket.instances).toHaveLength(1);
		expect(shard.websocket).toBe(socket);
	});

	test('a failed public timeout reconnect preserves the active resume session', async () => {
		const { shard, socket } = await createConnectedShard({ reconnectTimeout: 0 });
		shard.data = {
			resume_seq: 42,
			resume_gateway_url: 'wss://resume.discord.gg',
			session_id: 'session-a',
		};
		shard.pendingGuilds = new Set(['guild']);
		socket.close.mockImplementationOnce(() => {
			throw new RangeError('invalid close frame');
		});
		socket.open();

		await expect(shard.reconnect(ShardSocketCloseCodes.Timeout)).rejects.toThrow('invalid close frame');

		expect(shard.data.resume_seq).toBe(42);
		expect(shard.data.resume_gateway_url).toBe('wss://resume.discord.gg');
		expect(shard.data.session_id).toBe('session-a');
		expect(shard.pendingGuilds).toEqual(new Set(['guild']));
		expect(shard.websocket).toBe(socket);
		expect(shard.isOpen).toBe(true);
	});

	test('a rejected dispatch handler is logged instead of crashing the process', async () => {
		// setImmediate stays real so the unhandled-rejection check runs after Node reports pending rejections.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const failure = new Error('onDispatch failed');
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		const manager = createManager(1, 1, async (_shardId, packet) => {
			if (packet.t === GatewayDispatchEvents.MessageCreate) throw failure;
		});
		try {
			await manager.spawnShards();
			const logError = vi.spyOn(manager.get(0)!.logger, 'error').mockImplementation(() => undefined);
			const socket = FakeBaseSocket.instances[0]!;
			socket.open();
			socket.message(hello());
			await socket.waitForSent(1);
			socket.message(ready(1));
			socket.message({
				op: GatewayOpcodes.Dispatch,
				t: GatewayDispatchEvents.MessageCreate,
				s: 2,
				d: {
					id: '1300000000000000001',
					channel_id: '1300000000000000002',
					author: { id: '1300000000000000003', username: 'user', discriminator: '0', global_name: null, avatar: null },
					content: 'hello',
					timestamp: '2026-12-08T00:00:00.000000+00:00',
					edited_timestamp: null,
					tts: false,
					mention_everyone: false,
					mentions: [],
					mention_roles: [],
					attachments: [],
					embeds: [],
					pinned: false,
					type: 0,
				},
			});
			await new Promise(resolve => setImmediate(resolve));

			expect(logError).toHaveBeenCalledWith(`Failed to handle ${GatewayDispatchEvents.MessageCreate}`, failure);
			expect(unhandled).not.toHaveBeenCalled();
			expect(manager.get(0)!.isOpen).toBe(true);
		} finally {
			process.off('unhandledRejection', unhandled);
			manager.disconnectAll();
		}
	});

	test('manager-owned shards re-identify through the shared max_concurrency queue', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const manager = createManager(2, 1);
		await manager.spawnShards();
		expect(FakeBaseSocket.instances).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(5.5e3);
		expect(FakeBaseSocket.instances).toHaveLength(2);

		const [first, second] = FakeBaseSocket.instances as [FakeBaseSocket, FakeBaseSocket];
		for (const [index, socket] of [first, second].entries()) {
			socket.open();
			socket.message(hello());
			await socket.waitForSent(1);
			socket.message(ready(1, `session-${index}`));
		}
		// Let the startup Identify window close so only the re-identifies compete for it.
		await vi.advanceTimersByTimeAsync(10e3);

		// A resumed session does not identify, so it never waits for an Identify slot.
		first.message(gatewayPacket(GatewayOpcodes.Reconnect));
		second.message(gatewayPacket(GatewayOpcodes.Reconnect));
		await FakeBaseSocket.waitForInstances(4);
		const [, , firstResume, secondResume] = FakeBaseSocket.instances as FakeBaseSocket[];
		for (const socket of [firstResume!, secondResume!]) {
			socket.open();
			socket.message(hello());
			await socket.waitForSent(1);
			expect(socket.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Resume })]);
			socket.message({ op: GatewayOpcodes.Dispatch, t: GatewayDispatchEvents.Resumed, s: 2, d: {} });
		}

		// Both sessions are lost together, as after an outage longer than Discord keeps them.
		firstResume!.message(gatewayPacket(GatewayOpcodes.InvalidSession, false));
		secondResume!.message(gatewayPacket(GatewayOpcodes.InvalidSession, false));
		await vi.advanceTimersByTimeAsync(0);
		expect(FakeBaseSocket.instances).toHaveLength(5);

		await vi.advanceTimersByTimeAsync(5.5e3 - 1);
		expect(FakeBaseSocket.instances).toHaveLength(5);
		await vi.advanceTimersByTimeAsync(1);
		expect(FakeBaseSocket.instances).toHaveLength(6);

		for (const socket of FakeBaseSocket.instances.slice(4)) {
			socket.open();
			socket.message(hello());
			await socket.waitForSent(1);
			expect(socket.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Identify })]);
		}
		manager.disconnectAll();
	});

	test('an op 7 Reconnect before READY waits for the manager Identify slot', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const manager = createManager(1, 1);
		await manager.spawnShards();
		const first = FakeBaseSocket.instances[0]!;
		first.open();
		first.message(hello());
		await first.waitForSent(1);
		expect(first.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Identify })]);

		// No READY yet, so the replacement must identify again inside the same bucket.
		first.message(gatewayPacket(GatewayOpcodes.Reconnect));
		await vi.advanceTimersByTimeAsync(5.5e3 - 1);
		expect(FakeBaseSocket.instances).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(FakeBaseSocket.instances).toHaveLength(2);

		const second = FakeBaseSocket.instances[1]!;
		second.open();
		second.message(hello());
		await second.waitForSent(1);
		expect(second.sent).toEqual([expect.objectContaining({ op: GatewayOpcodes.Identify })]);
		manager.disconnectAll();
	});

	test('a failed resharding check is logged instead of crashing the process', async () => {
		vi.useFakeTimers();
		const failure = new Error('gateway bot unavailable');
		const getInfo = vi.fn().mockRejectedValue(failure);
		const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		try {
			const manager = new ShardManager({
				token: 'token',
				intents: 0,
				info: {
					url: 'wss://gateway.discord.gg',
					shards: 1,
					session_start_limit: { total: 1, remaining: 1, reset_after: 0, max_concurrency: 1 },
				},
				handlePayload: vi.fn(),
				resharding: { getInfo, interval: 1_000, percentage: 80 },
			});

			await manager.startResharder();
			await vi.advanceTimersByTimeAsync(1_000);
			await new Promise(resolve => process.nextTick(resolve));

			expect(getInfo).toHaveBeenCalledOnce();
			expect(logError).toHaveBeenCalledWith('Resharding check failed', failure);
			expect(unhandled).not.toHaveBeenCalled();
			// A failure must not switch on the debug logger the user left disabled.
			expect(manager.debugger).toBeUndefined();
		} finally {
			process.off('unhandledRejection', unhandled);
		}
	});
});
