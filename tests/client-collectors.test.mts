import { apiMessage, MockGateway } from '@slipher/testing';
import { describe, expect, test, vi } from 'vitest';
import { Client } from '../src/client';
import { Collectors } from '../src/client/collectors';
import { Command, Declare } from '../src/commands';
import { HandleCommand } from '../src/commands/handle';
import type { GatewayDispatchPayload } from '../src/types';

function rawPacket(): GatewayDispatchPayload {
	return {
		op: 0,
		s: 1,
		t: 'READY',
		d: {},
	} as GatewayDispatchPayload;
}

// Packets enter through the handler a ShardManager calls for every DISPATCH.
function createGatewayClient() {
	const client = new Client({ getRC: async () => ({ locations: {} }), commands: { prefix: () => ['!'] } } as never);
	const gateway = new MockGateway();
	client.setServices({ gateway: gateway as never, handleCommand: HandleCommand });
	let sequence = 0;
	const dispatchMessage = (content: string) =>
		gateway.options.handlePayload!(0, { op: 0, s: ++sequence, t: 'MESSAGE_CREATE', d: apiMessage({ content }) });
	return { client, dispatchMessage };
}

describe('client collectors', () => {
	test('runs camelCase collectors for raw gateway dispatch names', async () => {
		const collectors = new Collectors();
		const packet = rawPacket();
		const run = vi.fn((_packet, stop) => stop('done'));

		collectors.create({
			event: 'raw',
			filter(value) {
				expect(value).toBe(packet);
				return true;
			},
			run,
		});

		await collectors.run('RAW', packet, {} as never);

		expect(run).toHaveBeenCalledWith(packet, expect.any(Function));
		expect(collectors.values.get('raw')).toHaveLength(0);
		expect(collectors.values.has('RAW' as never)).toBe(false);
	});

	test('preserves tuple payloads for custom and transformed gateway events', async () => {
		const client = new Client({ getRC: async () => ({ locations: {} }), plugins: [] } as never);
		const customSeen: unknown[] = [];
		client.collectors.create({
			event: 'commandsLoaded',
			filter(arg) {
				customSeen.push(arg);
				return true;
			},
			run: () => {},
		});
		await client.events.runCustom('commandsLoaded', {
			kind: 'commands',
			total: 0,
			items: [],
			plugin: { total: 0, sources: {} },
		});
		expect(customSeen).toEqual([[{ kind: 'commands', total: 0, items: [], plugin: { total: 0, sources: {} } }]]);

		const collectors = new Collectors();
		const oldUser = { id: 'u1' };
		const gatewaySeen: unknown[] = [];
		collectors.create({
			event: 'userUpdate',
			filter(value) {
				gatewaySeen.push(value);
				return true;
			},
			run: () => {},
		});
		await collectors.run(
			'USER_UPDATE',
			{ id: 'u1', username: 'updated', discriminator: '0', avatar: null } as never,
			{ cache: { users: { get: async () => oldUser } } } as never,
		);
		expect(gatewaySeen).toEqual([[expect.objectContaining({ id: 'u1', username: 'updated' }), oldUser]]);
	});

	test('a failing collector does not skip sibling collectors or the prefix command for that packet', async () => {
		const ran: string[] = [];
		@Declare({ name: 'ping', description: 'ping' })
		class Ping extends Command {
			run() {
				ran.push('command');
			}
		}
		const { client, dispatchMessage } = createGatewayClient();
		client.commands.set([Ping]);
		const onFail = vi.fn();
		client.events.onFail = onFail;
		const error = new Error('collector filter failed');
		client.collectors.create({
			event: 'messageCreate',
			filter() {
				throw error;
			},
			run: () => ran.push('broken collector'),
		});
		client.collectors.create({ event: 'messageCreate', filter: () => true, run: () => ran.push('collector') });

		await dispatchMessage('!ping');

		expect(ran).toEqual(['collector', 'command']);
		expect(onFail).toHaveBeenCalledExactlyOnceWith('MESSAGE_CREATE', error);
	});

	test('each failing RAW collector is reported on its own and does not skip its siblings', async () => {
		const { client, dispatchMessage } = createGatewayClient();
		const failures = [new Error('first collector failed'), new Error('second collector failed')];
		const reported = Promise.withResolvers<void>();
		const onFail = vi.fn(() => {
			if (onFail.mock.calls.length === failures.length) reported.resolve();
		});
		client.events.onFail = onFail;
		const run = vi.fn();
		for (const error of failures)
			client.collectors.create({
				event: 'raw',
				filter: () => true,
				run() {
					throw error;
				},
				onRunError(_packet, cause) {
					throw cause;
				},
			});
		client.collectors.create({ event: 'raw', filter: () => true, run });

		await dispatchMessage('raw');
		await reported.promise;

		expect(run).toHaveBeenCalledOnce();
		expect(onFail.mock.calls).toEqual(failures.map(error => ['RAW', error]));
	});

	test('a stale stop() never stops a later collector of the same event', async () => {
		const { client, dispatchMessage } = createGatewayClient();
		let stopFirst!: (reason?: string) => unknown;
		client.collectors.create({
			event: 'messageCreate',
			filter: () => true,
			run(_message, stop) {
				stopFirst = stop;
				return stop('first done');
			},
		});
		await dispatchMessage('first');
		// Stopping again after the collector already ended is a no-op.
		await stopFirst('first stale');

		const onStop = vi.fn();
		const run = vi.fn();
		client.collectors.create({ event: 'messageCreate', filter: () => true, run, onStop });
		await stopFirst('first stale again');
		await dispatchMessage('second');

		expect(onStop).not.toHaveBeenCalled();
		expect(run).toHaveBeenCalledOnce();
	});
});

describe('client readiness', () => {
	// Shard readiness is what ShardManager tracks; packets enter the client as a shard dispatches them.
	function readinessClient() {
		const client = new Client({ getRC: async () => ({ locations: {} }) } as never);
		const shards = [{ isReady: false }, { isReady: false }];
		client.gateway = new Map(shards.map((shard, id) => [id, shard])) as never;
		const botReady = vi.fn();
		const runEvent = client.events.runEvent.bind(client.events);
		vi.spyOn(client.events, 'runEvent').mockImplementation((name, ...args) => {
			if (name === 'BOT_READY') botReady();
			return runEvent(name, ...args);
		});
		const dispatch = (shardId: number, t: string, d: object = {}) =>
			(client as unknown as { onPacket(shardId: number, packet: object): Promise<unknown> }).onPacket(shardId, {
				op: 0,
				s: 1,
				t,
				d,
			});
		const ready = (shardId: number) =>
			dispatch(shardId, 'READY', { user: { id: '1', username: 'bot' }, application: { id: '2', flags: 0 } });
		return { client, shards, botReady, dispatch, ready };
	}

	test('a shard resuming while the last one loads its guilds still emits botReady once', async () => {
		const { shards, botReady, dispatch, ready } = readinessClient();
		await ready(0);
		shards[0]!.isReady = true;
		await dispatch(0, 'GUILDS_READY');
		// Shard 0 reconnects (op 7) and is resuming when shard 1 finishes loading its guilds.
		shards[0]!.isReady = false;
		await ready(1);
		shards[1]!.isReady = true;
		await dispatch(1, 'GUILDS_READY');
		expect(botReady).not.toHaveBeenCalled();

		shards[0]!.isReady = true;
		await dispatch(0, 'RESUMED');
		await dispatch(1, 'RESUMED');
		expect(botReady).toHaveBeenCalledOnce();
	});

	test('botReady runs once per process, even when shards finish together or re-identify later', async () => {
		const { client, shards, botReady, dispatch, ready } = readinessClient();
		const guildsReady = Promise.withResolvers<void>();
		const execute = client.events.execute.bind(client.events);
		// A slow guildsReady listener keeps the first shard's dispatch open while the second shard finishes.
		vi.spyOn(client.events, 'execute').mockImplementation(async (packet, ...args) => {
			if (packet.t === 'GUILDS_READY') await guildsReady.promise;
			return execute(packet, ...args);
		});
		await Promise.all([ready(0), ready(1)]);
		shards[0]!.isReady = true;
		const first = dispatch(0, 'GUILDS_READY');
		shards[1]!.isReady = true;
		const second = dispatch(1, 'GUILDS_READY');
		guildsReady.resolve();
		await Promise.all([first, second]);
		expect(botReady).toHaveBeenCalledOnce();

		// Shard 0 re-identifies (op 9) and loads its guilds again while shard 1 stays ready.
		shards[0]!.isReady = false;
		await ready(0);
		shards[0]!.isReady = true;
		await dispatch(0, 'GUILDS_READY');
		expect(botReady).toHaveBeenCalledOnce();
	});
});
