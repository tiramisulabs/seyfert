import { describe, expect, test, vi } from 'vitest';
import {
	GatewayDispatchEvents,
	GatewayIntentBits,
	GatewayOpcodes,
	type GatewaySendPayload,
	PresenceUpdateStatus,
} from '../src/types';
import { ShardManager, WorkerManager } from '../src/websocket';

function gatewayInfo() {
	return {
		session_start_limit: {
			max_concurrency: 1,
			remaining: 1000,
			reset_after: 0,
			total: 1000,
		},
		shards: 1,
		url: 'wss://gateway.discord.gg',
	};
}

function createShardManager(options: Partial<ConstructorParameters<typeof ShardManager>[0]> = {}) {
	return new ShardManager({
		token: 'token',
		intents: 0,
		info: gatewayInfo(),
		handlePayload() {},
		...options,
	});
}

function createWorkerManager(options: Partial<ConstructorParameters<typeof WorkerManager>[0]> = {}) {
	const messages: unknown[] = [];
	const manager = new WorkerManager({
		mode: 'custom',
		token: 'token',
		intents: 0,
		info: gatewayInfo(),
		shardStart: 0,
		shardEnd: 1,
		totalShards: 1,
		workers: 1,
		shardsPerWorker: 1,
		resharding: { interval: 0, percentage: 0, getInfo: async () => gatewayInfo() },
		adapter: {
			postMessage: (_workerId, body) => messages.push(body),
			spawn: () => {},
		},
		getRC: async () => ({
			token: 'token',
			intents: GatewayIntentBits.Guilds,
			locations: { base: '' },
		}),
		...options,
	} as ConstructorParameters<typeof WorkerManager>[0]);
	return { manager, messages };
}

describe('gateway send chokepoints', () => {
	test('ShardManager.setPresence propagates send failures while sending to every shard', async () => {
		const manager = createShardManager();
		const first = manager.create(0);
		const second = manager.create(1);
		const error = new Error('presence send failed');
		const firstSend = vi.spyOn(first, 'send').mockRejectedValue(error);
		const secondSend = vi.spyOn(second, 'send').mockResolvedValue(undefined);
		try {
			await expect(
				manager.setPresence({ activities: [], afk: false, since: null, status: PresenceUpdateStatus.Online }),
			).rejects.toBe(error);
			expect(firstSend).toHaveBeenCalledOnce();
			expect(secondSend).toHaveBeenCalledOnce();
		} finally {
			firstSend.mockRestore();
			secondSend.mockRestore();
		}
	});

	test('guild member requests clean up timeouts across send errors, retry failures, and completed responses', async () => {
		vi.useFakeTimers();
		try {
			const failingShard = createShardManager().create(0);
			const sendError = new Error('member request send failed');
			const failSend = vi.spyOn(failingShard, 'send').mockRejectedValue(sendError);
			await expect(failingShard.requestGuildMember({ guild_id: 'guild', query: '', limit: 0 })).rejects.toBe(sendError);
			expect(vi.getTimerCount()).toBe(0);
			failSend.mockRestore();

			const retryShard = createShardManager().create(0);
			const retryError = new Error('member request retry failed');
			const retrySend = vi.spyOn(retryShard, 'send').mockResolvedValueOnce(undefined).mockRejectedValueOnce(retryError);
			const pendingRetry = retryShard.requestGuildMember({ guild_id: 'guild', query: '', limit: 0 });
			const rejection = expect(pendingRetry).rejects.toBe(retryError);
			const retryNonce = (retrySend.mock.calls[0][1].d as { nonce: string }).nonce;
			retryShard.onpacket({
				op: GatewayOpcodes.Dispatch,
				t: GatewayDispatchEvents.RateLimited,
				s: 1,
				d: {
					opcode: GatewayOpcodes.RequestGuildMembers,
					retry_after: 0,
					meta: { guild_id: 'guild', nonce: retryNonce },
				},
			});
			await vi.advanceTimersByTimeAsync(500);
			await rejection;
			expect(retrySend).toHaveBeenCalledTimes(2);
			expect(vi.getTimerCount()).toBe(0);
			retrySend.mockRestore();

			const settledShard = createShardManager().create(0);
			const settledSend = vi.spyOn(settledShard, 'send').mockResolvedValue(undefined);
			const pendingSettled = settledShard.requestGuildMember({ guild_id: 'guild', query: '', limit: 0 });
			const settledNonce = (settledSend.mock.calls[0][1].d as { nonce: string }).nonce;
			settledShard.onpacket({
				op: GatewayOpcodes.Dispatch,
				t: GatewayDispatchEvents.RateLimited,
				s: 1,
				d: {
					opcode: GatewayOpcodes.RequestGuildMembers,
					retry_after: 0,
					meta: { guild_id: 'guild', nonce: settledNonce },
				},
			});
			settledShard.onpacket({
				op: GatewayOpcodes.Dispatch,
				t: GatewayDispatchEvents.GuildMembersChunk,
				s: 2,
				d: { guild_id: 'guild', members: [], chunk_index: 0, chunk_count: 1, nonce: settledNonce },
			});
			await expect(pendingSettled).resolves.toEqual({ members: [], presences: [] });
			await vi.advanceTimersByTimeAsync(500);
			expect(settledSend).toHaveBeenCalledOnce();
			expect(vi.getTimerCount()).toBe(0);
			settledSend.mockRestore();
		} finally {
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});

	test('an exhausted send window whose refill is overdue keeps sending without blocking the event loop', async () => {
		vi.useFakeTimers();
		const shard = createShardManager().create(0);
		const socketSend = vi.fn();
		shard.websocket = { readyState: 1, send: socketSend } as never;
		const heartbeat = { op: GatewayOpcodes.Heartbeat, d: null } as const;
		const limit = shard.bucket.options.limit;
		let clockReads = 0;
		try {
			for (let i = 0; i < limit; i++) await shard.send(false, heartbeat);
			expect(socketSend).toHaveBeenCalledTimes(limit);

			// The window's deadline passes while its refill timer is still waiting for a turn, such as behind a
			// slow packet handler. Moving only the clock leaves that timer pending.
			vi.setSystemTime(Date.now() + 60_000);
			const readClock = Date.now;
			vi.spyOn(Date, 'now').mockImplementation(() => {
				// A limiter that loops without yielding reads the clock forever; fail instead of hanging the run.
				if (++clockReads > 1_000) throw new Error('send limiter looped without yielding');
				return readClock();
			});

			const overdue = shard.send(false, heartbeat);
			for (let i = 0; i < 10; i++) await Promise.resolve();

			expect(socketSend).toHaveBeenCalledTimes(limit + 1);
			await overdue;
		} finally {
			vi.restoreAllMocks();
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});

	test('ShardManager.send rejects missing shards and applies payload transform or veto hooks', async () => {
		const sent: GatewaySendPayload[] = [];
		const manager = createShardManager({
			handleSendPayload: (_shardId, payload) => ({ ...payload, d: 42 }) as GatewaySendPayload,
		});

		await expect(manager.send(0, { op: GatewayOpcodes.Heartbeat, d: null })).rejects.toMatchObject({
			metadata: expect.objectContaining({ detail: `Shard #0 doesn't exist` }),
		});

		manager.set(0, {
			send: async (_force: boolean, payload: GatewaySendPayload) => sent.push(payload),
		} as never);

		await expect(manager.send(0, { op: GatewayOpcodes.Heartbeat, d: null })).resolves.toBe(true);
		expect(sent).toEqual([{ op: GatewayOpcodes.Heartbeat, d: 42 }]);

		manager.options.handleSendPayload = () => null;
		await expect(manager.send(0, { op: GatewayOpcodes.Heartbeat, d: null })).resolves.toBe(false);
		expect(sent).toEqual([{ op: GatewayOpcodes.Heartbeat, d: 42 }]);
	});

	test('WorkerManager rejects shard ids outside the configured shard range', () => {
		const { manager } = createWorkerManager({
			shardStart: 4,
			shardEnd: 6,
			totalShards: 6,
			workers: 1,
			shardsPerWorker: 2,
		});

		expect(manager.calculateWorkerId(4)).toBe(0);
		expect(manager.calculateWorkerId(5)).toBe(0);
		expect(() => manager.calculateWorkerId(3)).toThrow(/Invalid shardId/);
		expect(() => manager.calculateWorkerId(6)).toThrow(/Invalid shardId/);
	});

	test('WorkerManager.send settles acknowledgements across veto, reentrant ack, and transport failure', async () => {
		const { manager: vetoManager, messages } = createWorkerManager({
			handleSendPayload: () => null,
		});
		vetoManager.set(0, {});
		await expect(vetoManager.send({ op: GatewayOpcodes.Heartbeat, d: null }, 0)).resolves.toBe(false);
		expect(messages).toEqual([]);

		let reentrantManager!: WorkerManager;
		({ manager: reentrantManager } = createWorkerManager({
			adapter: {
				spawn() {},
				async postMessage(workerId, message) {
					if (
						typeof message !== 'object' ||
						message === null ||
						!('type' in message) ||
						message.type !== 'SEND_PAYLOAD' ||
						!('nonce' in message) ||
						typeof message.nonce !== 'string'
					)
						return;
					await reentrantManager.handleWorkerMessage({
						type: 'RESULT_PAYLOAD',
						workerId,
						nonce: message.nonce,
					});
				},
			},
		}));
		reentrantManager.set(0, {});
		await expect(reentrantManager.send({ op: GatewayOpcodes.Heartbeat, d: null }, 0)).resolves.toBe(true);
		expect(reentrantManager.promises).toHaveLength(0);

		const transportError = new Error('transport failed');
		const { manager: failingManager } = createWorkerManager({
			adapter: {
				spawn() {},
				async postMessage() {
					throw transportError;
				},
			},
		});
		failingManager.set(0, {});
		await expect(failingManager.send({ op: GatewayOpcodes.Heartbeat, d: null }, 0)).rejects.toBe(transportError);
		expect(failingManager.promises).toHaveLength(0);
	});

	test('WorkerManager.start respects an explicit zero intents option', async () => {
		const { manager } = createWorkerManager({ intents: 0 });

		await manager.start();

		expect(manager.options.intents).toBe(0);
	});
});
