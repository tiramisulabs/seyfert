// biome-ignore assist/source/organizeImports: The root entrypoint must initialize before BaseClient to avoid the client barrel cycle.
import {
	apiMember,
	apiMessage,
	apiUser,
	apiVoiceState,
	chatInputInteraction,
	messageCommandInteraction,
} from '@slipher/testing';
import { assert, describe, expect, test, vi } from 'vitest';
import {
	Cache,
	CacheFrom,
	ChannelType,
	Client,
	createEvent,
	GatewayDispatchEvents,
	InteractionType,
	LimitedMemoryAdapter,
	MemoryAdapter,
	PresenceUpdateStatus,
} from '../src/index';
import { Bans } from '../src/cache/resources/bans';
import { Roles } from '../src/cache/resources/roles';
import { Users } from '../src/cache/resources/users';
import type {
	Adapter,
	AdapterEntry,
	APIOverwrite,
	APIRole,
	APIUser,
	CacheStructuresOptions,
	DisabledCache,
	GatewayDispatchPayload,
	PresenceUpdateReceiveStatus,
} from '../src/index';
import { BaseClient } from '../src/client/base';
import { PRESENCE_UPDATE } from '../src/events/hooks/presence';

const intents = 53608447;
const adapterKinds = ['MemoryAdapter', 'LimitedMemoryAdapter'] as const;

interface TestAdapterOptions {
	encode?(data: any): any;
	decode?(data: any): unknown;
}

function createTestAdapter(kind: (typeof adapterKinds)[number], options: TestAdapterOptions = {}) {
	if (kind === 'LimitedMemoryAdapter') return new LimitedMemoryAdapter(options);
	return new MemoryAdapter({
		encode: options.encode ?? (data => data),
		decode: options.decode ?? (data => data),
	});
}

function channelWrite(guildId: string, name = guildId) {
	return [
		'channel.channel-1',
		{ id: 'channel-1', guild_id: guildId, name },
		[`channel.${guildId}`, 'channel-1'],
	] as const;
}

function presenceData(guildId: string, status: PresenceUpdateReceiveStatus) {
	return {
		activities: [],
		client_status: {},
		guild_id: guildId,
		status,
		user: { id: 'user-1' },
	};
}

describe('test memory cache adapter', () => {
	const adapter = new MemoryAdapter();

	test('discord cache', () => {
		const client = new Client({
			getRC: () => ({
				locations: { base: '', output: '' },
				intents,
				token: '',
			}),
		});
		client.setServices({ cache: { adapter } });
		return client.cache.testAdapter();
	});

	test('get and values preserve falsy decoded values', () => {
		const primitiveAdapter = new MemoryAdapter({
			encode: data => data,
			decode: data => data,
		});

		primitiveAdapter.bulkSet([
			['user.0', 0, ['user', '0']],
			['user.false', false, ['user', 'false']],
			['user.empty', '', ['user', 'empty']],
		]);

		expect(primitiveAdapter.get('user.0')).toBe(0);
		expect(primitiveAdapter.get('user.false')).toBe(false);
		expect(primitiveAdapter.get('user.empty')).toBe('');
		expect(primitiveAdapter.bulkGet(['user.0', 'user.false', 'user.empty'])).toEqual([0, false, '']);
		expect(primitiveAdapter.values('user')).toEqual([0, false, '']);
	});

	test.each(['bulkSet', 'bulkPatch'] as const)('%s derives cache entries and relationships', async operation => {
		const adapter = new MemoryAdapter();
		const client: any = {};
		const cache = new Cache(0, adapter, {}, client);
		client.cache = cache;
		const entries: Parameters<Cache['bulkSet']>[0] = [
			[CacheFrom.Test, 'users', { id: 'user-1', username: 'user', discriminator: '0', avatar: null }, 'user-1'],
			[
				CacheFrom.Test,
				'members',
				{
					user: { id: 'user-1', username: 'user', discriminator: '0', avatar: null },
					roles: [],
					joined_at: '2024-01-01T00:00:00.000Z',
					deaf: false,
					mute: false,
					flags: 0,
				},
				'user-1',
				'guild-1',
			],
			[
				CacheFrom.Test,
				'messages',
				{
					id: 'message-1',
					channel_id: 'channel-1',
					author: { id: 'user-1', username: 'user', discriminator: '0', avatar: null },
				},
				'message-1',
				'channel-1',
			],
		];

		await cache[operation](entries);

		expect(await cache.users?.raw('user-1')).toMatchObject({ id: 'user-1', username: 'user' });
		expect(await cache.members?.raw('user-1', 'guild-1')).toMatchObject({
			guild_id: 'guild-1',
			user: { id: 'user-1', username: 'user' },
		});
		expect(await cache.messages?.raw('message-1')).toMatchObject({
			id: 'message-1',
			channel_id: 'channel-1',
			user_id: 'user-1',
		});
		expect(await cache.users?.count()).toBe(1);
		expect(await cache.members?.count('guild-1')).toBe(1);
		expect(await cache.messages?.count('channel-1')).toBe(1);
	});
});

describe.each(adapterKinds)('%s guild-scoped presences', kind => {
	test('keeps one independently mutable entry per guild', async () => {
		const client: any = {};
		const cache = new Cache(0, createTestAdapter(kind), {}, client);
		client.cache = cache;

		await cache.bulkSet([
			[CacheFrom.Test, 'presences', presenceData('guild-1', PresenceUpdateStatus.Online), 'user-1', 'guild-1'],
			[CacheFrom.Test, 'presences', presenceData('guild-2', PresenceUpdateStatus.Idle), 'user-1', 'guild-2'],
		]);

		expect(
			await cache.bulkGet([
				['presences', 'user-1', 'guild-1'],
				['presences', 'user-1', 'guild-2'],
			]),
		).toEqual({
			presences: [
				expect.objectContaining({ guild_id: 'guild-1', status: 'online' }),
				expect.objectContaining({ guild_id: 'guild-2', status: 'idle' }),
			],
		});
		expect(await cache.presences?.keys('guild-1')).toEqual(['presence.guild-1.user-1']);
		expect(await cache.presences?.values('guild-2')).toEqual([
			expect.objectContaining({ guild_id: 'guild-2', status: 'idle' }),
		]);
		expect(await cache.presences?.count('guild-1')).toBe(1);
		expect(await cache.presences?.contains('user-1', 'guild-2')).toBe(true);

		await cache.presences?.set(
			CacheFrom.Test,
			'user-1',
			'guild-1',
			presenceData('guild-1', PresenceUpdateStatus.DoNotDisturb),
		);
		expect(await cache.presences?.get('user-1', 'guild-1')).toMatchObject({ status: 'dnd' });
		expect(await cache.presences?.get('user-1', 'guild-2')).toMatchObject({ status: 'idle' });

		await cache.presences?.remove('user-1', 'guild-1');
		expect(await cache.presences?.get('user-1', 'guild-1')).toBeNull();
		expect(await cache.presences?.get('user-1', 'guild-2')).toMatchObject({ status: 'idle' });
	});

	test('guild cleanup removes only that guild presence', async () => {
		const client: any = {};
		const cache = new Cache(0, createTestAdapter(kind), {}, client);
		client.cache = cache;

		await cache.presences?.set(
			CacheFrom.Test,
			'user-1',
			'guild-1',
			presenceData('guild-1', PresenceUpdateStatus.Online),
		);
		await cache.presences?.set(CacheFrom.Test, 'user-1', 'guild-2', presenceData('guild-2', PresenceUpdateStatus.Idle));
		await cache.guilds?.remove('guild-1');

		expect(await cache.presences?.get('user-1', 'guild-1')).toBeNull();
		expect(await cache.presences?.get('user-1', 'guild-2')).toMatchObject({ status: 'idle' });
	});

	test('member removal removes only that guild presence', async () => {
		const client: any = {};
		const cache = new Cache(0, createTestAdapter(kind), {}, client);
		client.cache = cache;
		await cache.presences?.set(
			CacheFrom.Test,
			'user-1',
			'guild-1',
			presenceData('guild-1', PresenceUpdateStatus.Online),
		);
		await cache.presences?.set(CacheFrom.Test, 'user-1', 'guild-2', presenceData('guild-2', PresenceUpdateStatus.Idle));

		await cache.onPacket({
			d: {
				guild_id: 'guild-1',
				user: { avatar: null, discriminator: '0', global_name: null, id: 'user-1', username: 'user' },
			},
			op: 0,
			s: 1,
			t: GatewayDispatchEvents.GuildMemberRemove,
		});

		expect(await cache.presences?.get('user-1', 'guild-1')).toBeNull();
		expect(await cache.presences?.get('user-1', 'guild-2')).toMatchObject({ status: 'idle' });
	});

	test('presence hook reads the previous value from the event guild', async () => {
		const client: any = {};
		const cache = new Cache(0, createTestAdapter(kind), {}, client);
		client.cache = cache;
		await cache.presences?.set(
			CacheFrom.Test,
			'user-1',
			'guild-1',
			presenceData('guild-1', PresenceUpdateStatus.Online),
		);
		await cache.presences?.set(CacheFrom.Test, 'user-1', 'guild-2', presenceData('guild-2', PresenceUpdateStatus.Idle));

		const [, previous] = await PRESENCE_UPDATE(
			client,
			presenceData('guild-1', PresenceUpdateStatus.DoNotDisturb) as Parameters<typeof PRESENCE_UPDATE>[1],
		);

		expect(previous).toMatchObject({ guild_id: 'guild-1', status: 'online' });
	});
});

describe.each(adapterKinds)('%s custom cache routing', kind => {
	test.each([['guild indexed', 'custom.entry', ['custom.guild-1', 'entry'], true]] as const)(
		'routes a %s entry',
		(_layout, key, relationship, indexed) => {
			const adapter = createTestAdapter(kind);
			adapter.set(key, { id: 'entry' }, relationship);

			assert.deepEqual(adapter.get(key), { id: 'entry' });
			assert.deepEqual(adapter.keys(relationship[0]), [key]);
			assert.equal(adapter.contains(relationship[0], relationship[1]), true);
			if (adapter instanceof LimitedMemoryAdapter) {
				assert.equal(adapter.keyToStorage.size, indexed ? 1 : 0);
			} else {
				assert.equal(adapter.buckets.size, 1);
				assert.equal(adapter.relationships.size, 1);
			}

			adapter.remove(key);
			assert.equal(adapter.get(key), null);
			assert.equal(adapter.contains(relationship[0], relationship[1]), false);
			if (adapter instanceof MemoryAdapter) {
				assert.equal(adapter.buckets.size, 0);
				assert.equal(adapter.relationships.size, 0);
			}
		},
	);
});

describe.each(adapterKinds)('%s relationship removal', kind => {
	test.each([
		['user.', 'user'],
		['channel.', 'channel.guild-1'],
	] as const)('removes only selected entries from %s', (prefix, relationship) => {
		const adapter = createTestAdapter(kind);
		adapter.set(`${prefix}first`, { id: 'first' }, [relationship, 'first']);
		adapter.set(`${prefix}second`, { id: 'second' }, [relationship, 'second']);

		adapter.removeToRelationship(relationship, 'first');
		assert.equal(adapter.get(`${prefix}first`), null);
		assert.equal(adapter.contains(relationship, 'first'), false);
		assert.deepEqual(adapter.keys(relationship), [`${prefix}second`]);
		assert.deepEqual(adapter.get(`${prefix}second`), { id: 'second' });

		adapter.removeToRelationship(relationship, ['missing', 'second']);
		assert.equal(adapter.count(relationship), 0);
		assert.equal(adapter.get(`${prefix}second`), null);
		if (adapter instanceof LimitedMemoryAdapter) {
			assert.equal(adapter.storage.size, 0);
			assert.equal(adapter.keyToStorage.size, 0);
		} else {
			assert.equal(adapter.buckets.size, 0);
			assert.equal(adapter.relationships.size, 0);
		}
	});
});

describe('test limited memory cache adapter', () => {
	const adapter = new LimitedMemoryAdapter();

	test('discord cache', () => {
		const client = new Client({
			getRC: () => ({
				locations: { base: '', output: '' },
				intents,
				token: '',
			}),
		});
		client.setServices({ cache: { adapter } });
		return client.cache.testAdapter();
	});

	test('bulkGet preserves falsy decoded values', () => {
		const primitiveAdapter = new LimitedMemoryAdapter({
			encode: data => data,
			decode: data => data,
		});

		primitiveAdapter.bulkSet([
			['user.0', 0, ['user', '0']],
			['user.false', false, ['user', 'false']],
			['user.empty', '', ['user', 'empty']],
		]);

		expect(primitiveAdapter.bulkGet(['user.0', 'user.false', 'user.empty'])).toEqual([0, false, '']);
	});

	test('guild removal clears message and overwrite cache indexes', async () => {
		const client = new Client({
			getRC: () => ({
				locations: { base: '', output: '' },
				intents,
				token: '',
			}),
		});
		client.setServices({ cache: { adapter: new LimitedMemoryAdapter() } });

		const guildId = 'guild-1';
		const channelId = 'channel-1';
		await client.cache.channels?.set(CacheFrom.Test, channelId, guildId, {
			id: channelId,
			guild_id: guildId,
			type: 0,
			name: 'general',
		} as any);
		await client.cache.messages?.set(CacheFrom.Test, 'message-1', channelId, {
			id: 'message-1',
			channel_id: channelId,
			content: 'hello',
			author: { id: 'user-1', username: 'user', discriminator: '0', avatar: null },
		} as any);
		await client.cache.overwrites?.set(CacheFrom.Test, channelId, guildId, [
			{ id: 'role-1', allow: '0', deny: '0', type: 0 },
		] as any);

		expect(await client.cache.messages?.count(channelId)).toBe(1);
		expect(await client.cache.overwrites?.count(guildId)).toBe(1);
		await client.cache.guilds?.remove(guildId);
		expect(await client.cache.messages?.count(channelId)).toBe(0);
		expect(await client.cache.overwrites?.count(guildId)).toBe(0);
		expect(await client.cache.overwrites?.raw(channelId)).toBeNull();
	});

	test('rebuilds resources when disabledCache is explicitly false', () => {
		const client = new Client({
			getRC: () => ({
				locations: { base: '', output: '' },
				intents,
				token: '',
			}),
		});

		client.setServices({ cache: { disabledCache: true } });
		assert.equal(client.cache.users, undefined);
		client.setServices({ cache: { disabledCache: false } });
		assert.notEqual(client.cache.users, undefined);
	});
});

describe.each(adapterKinds)('%s atomic write failures', kind => {
	test.each([
		['guild related', 'channel.channel-1', { id: 'channel-1', guild_id: 'guild-1' }, 'channel.guild-1', 'channel-1'],
		['message', 'message.message-1', { id: 'message-1', guild_id: 'guild-1' }, 'message.channel-1', 'message-1'],
	] as const)('does not create a %s relationship when encoding fails', (_label, key, value, to, id) => {
		const adapter = createTestAdapter(kind, {
			encode() {
				throw new Error('encode failed');
			},
		});

		expect(() => adapter.set(key, value, [to, id])).toThrow('encode failed');
		assert.equal(adapter.contains(to, id), false);
		if (adapter instanceof LimitedMemoryAdapter) {
			assert.equal(adapter.storage.size, 0);
		} else {
			assert.equal(adapter.buckets.size, 0);
			assert.equal(adapter.relationships.size, 0);
		}
	});

	test('does not create custom routing state when encoding fails', () => {
		let reject = true;
		const adapter = createTestAdapter(kind, {
			encode(data) {
				if (reject) throw new Error('encode failed');
				return data;
			},
		});

		expect(() => adapter.set('custom.entry', { id: 'entry' }, ['custom', 'entry'])).toThrow('encode failed');
		if (adapter instanceof LimitedMemoryAdapter) {
			assert.equal(adapter.storage.size, 0);
			assert.equal(adapter.keyToStorage.size, 0);
		} else {
			assert.equal(adapter.buckets.size, 0);
			assert.equal(adapter.relationships.size, 0);
		}
		reject = false;
		adapter.set('custom.entry', { id: 'entry' }, ['custom.guild-1', 'entry']);

		assert.deepEqual(adapter.keys('custom.guild-1'), ['custom.entry']);
	});

	test('preserves the old value when a replacement cannot encode', () => {
		let reject = false;
		const adapter = createTestAdapter(kind, {
			encode(data) {
				if (reject) throw new Error('encode failed');
				return data;
			},
		});
		adapter.set(...channelWrite('guild-1', 'old'));

		reject = true;
		expect(() => adapter.set(...channelWrite('guild-1', 'new'))).toThrow('encode failed');
		assert.equal((adapter.get('channel.channel-1') as { name: string }).name, 'old');
		assert.equal(adapter.contains('channel.guild-1', 'channel-1'), true);
	});

	test('propagates bulk failures without leaving an orphaned entry', () => {
		const adapter = createTestAdapter(kind, {
			encode(data) {
				if (data.id === 'user-2') throw new Error('encode failed');
				return data;
			},
		});

		expect(() =>
			adapter.bulkSet([
				['user.user-1', { id: 'user-1' }, ['user', 'user-1']],
				['user.user-2', { id: 'user-2' }, ['user', 'user-2']],
				['user.user-3', { id: 'user-3' }, ['user', 'user-3']],
			]),
		).toThrow('encode failed');
		assert.equal(adapter.get('user.user-2'), null);
		assert.equal(adapter.contains('user', 'user-2'), false);
		for (const id of ['user-1', 'user-3']) {
			assert.equal(adapter.contains('user', id), adapter.get(`user.${id}`) !== null);
		}
	});

	test('patch decode failures leave the value untouched', () => {
		let rejectDecode = false;
		const adapter = createTestAdapter(kind, {
			decode(data) {
				if (rejectDecode) throw new Error('decode failed');
				return data;
			},
		});
		adapter.set(...channelWrite('guild-1', 'old'));

		rejectDecode = true;
		expect(() => adapter.patch(...channelWrite('guild-1', 'new'))).toThrow('decode failed');
		rejectDecode = false;
		assert.equal((adapter.get('channel.channel-1') as { name: string }).name, 'old');
		assert.equal(adapter.contains('channel.guild-1', 'channel-1'), true);
	});
});

describe.each(adapterKinds)('%s atomic increments', kind => {
	test('uses the codec and preserves other fields and relationship ownership', () => {
		const adapter = createTestAdapter(kind, { encode: JSON.stringify, decode: JSON.parse });
		const original = { id: 'entry', count: 2, name: 'preserved' };
		adapter.set('custom.entry', original, ['custom.guild-1', 'entry']);
		expect(adapter.increment('custom.entry', 'count', 3)).toBe(5);
		expect(adapter.increment('custom.entry', 'count', -10, { min: 0 })).toBe(0);
		expect(adapter.increment('custom.entry', 'count', -1)).toBe(-1);
		expect(adapter.get('custom.entry')).toEqual({ ...original, count: -1 });
		expect(original.count).toBe(2);
		expect(adapter.getToRelationship('custom.guild-1')).toEqual(['entry']);
		adapter.removeRelationship('custom.guild-1');
		expect(adapter.get('custom.entry')).toBeNull();
	});

	test('does not create missing records or replace absent, inherited, or nonnumeric fields', () => {
		const decode = vi.fn(data => data);
		const adapter = createTestAdapter(kind, { decode });
		expect(adapter.increment('guild.absent', 'member_count', 1)).toBeUndefined();
		expect(decode).not.toHaveBeenCalled();
		expect(adapter.count('guild')).toBe(0);
		for (const data of [
			{},
			{ count: '2' },
			{ count: NaN },
			{ count: Infinity },
			Object.create({ count: 2 }),
			Object.assign([], { count: 2 }),
			null,
			2,
		]) {
			adapter.set('guild.guild-1', data, ['guild', 'guild-1']);
			expect(adapter.increment('guild.guild-1', 'count', 1)).toBeUndefined();
			expect(adapter.get('guild.guild-1')).toBe(data);
		}
	});

	test('rejects nonfinite arguments and overflow without changing the record', () => {
		const adapter = createTestAdapter(kind);
		const original = { count: Number.MAX_VALUE };
		adapter.set('guild.guild-1', original, ['guild', 'guild-1']);
		for (const [delta, options] of [
			[NaN, undefined],
			[Infinity, undefined],
			[1, { min: -Infinity }],
			[Number.MAX_VALUE, undefined],
		] as const) {
			expect(() => adapter.increment('guild.guild-1', 'count', delta, options)).toThrowError(
				expect.objectContaining({ code: 'BAD_OPTION', metadata: expect.objectContaining({ receivedType: 'number' }) }),
			);
			expect(adapter.get('guild.guild-1')).toBe(original);
		}
	});

	test.each(['decode', 'encode'] as const)('a failed %s leaves the original counter untouched', failure => {
		let reject = false;
		const adapter = createTestAdapter(kind, {
			encode(data) {
				if (reject && failure === 'encode') throw new Error('encode failed');
				return data;
			},
			decode(data) {
				if (reject && failure === 'decode') throw new Error('decode failed');
				return data;
			},
		});
		const original = { count: 2 };
		adapter.set('guild.guild-1', original, ['guild', 'guild-1']);
		reject = true;
		expect(() => adapter.increment('guild.guild-1', 'count', 1)).toThrow(`${failure} failed`);
		reject = false;
		expect(adapter.get('guild.guild-1')).toBe(original);
		expect(original.count).toBe(2);
		expect(adapter.contains('guild', 'guild-1')).toBe(true);
	});
});

describe('limited memory cache adapter ownership', () => {
	test('increments refresh expiration as patch does, while no-ops and failures keep the deadline', () => {
		vi.useFakeTimers();
		const adapter = new LimitedMemoryAdapter({ guild: { expire: 100 } });
		try {
			adapter.set('guild.updated', { count: 2 }, ['guild', 'updated']);
			adapter.set('guild.unchanged', { name: 'no counter' }, ['guild', 'unchanged']);
			adapter.set('guild.failed', { count: 2 }, ['guild', 'failed']);
			vi.advanceTimersByTime(80);
			expect(adapter.increment('guild.updated', 'count', 1)).toBe(3);
			expect(adapter.increment('guild.unchanged', 'count', 1)).toBeUndefined();
			expect(() => adapter.increment('guild.failed', 'count', NaN)).toThrow();
			vi.advanceTimersByTime(21);
			expect(adapter.contains('guild', 'updated')).toBe(true);
			expect(adapter.contains('guild', 'unchanged')).toBe(false);
			expect(adapter.contains('guild', 'failed')).toBe(false);
			vi.advanceTimersByTime(80);
			expect(adapter.get('guild.updated')).toBeNull();
		} finally {
			adapter.flush();
			vi.useRealTimers();
		}
	});

	test.each(['decode', 'encode'] as const)('a failed increment does not refresh expiration when %s throws', failure => {
		vi.useFakeTimers();
		let reject = false;
		const adapter = new LimitedMemoryAdapter({
			guild: { expire: 100 },
			encode(data) {
				if (reject && failure === 'encode') throw new Error('encode failed');
				return data;
			},
			decode(data) {
				if (reject && failure === 'decode') throw new Error('decode failed');
				return data;
			},
		});
		try {
			adapter.set('guild.guild-1', { count: 2 }, ['guild', 'guild-1']);
			vi.advanceTimersByTime(80);
			reject = true;
			expect(() => adapter.increment('guild.guild-1', 'count', 1)).toThrow(`${failure} failed`);
			vi.advanceTimersByTime(21);
			expect(adapter.contains('guild', 'guild-1')).toBe(false);
		} finally {
			adapter.flush();
			vi.useRealTimers();
		}
	});

	test('does not resurrect an expired counter before its cleanup timer fires', () => {
		vi.useFakeTimers();
		const adapter = new LimitedMemoryAdapter({ guild: { expire: 100 } });
		try {
			adapter.set('guild.guild-1', { count: 2 }, ['guild', 'guild-1']);
			vi.setSystemTime(Date.now() + 101);
			expect(adapter.increment('guild.guild-1', 'count', 1)).toBeUndefined();
			expect(adapter.get('guild.guild-1')).toBeNull();
			expect(adapter.contains('guild', 'guild-1')).toBe(false);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			adapter.flush();
			vi.useRealTimers();
		}
	});

	test('relocates message storage without changing its relationship owner', () => {
		const adapter = new LimitedMemoryAdapter();
		adapter.set('message.message-1', { id: 'message-1', channel_id: 'channel-1' }, ['message.channel-1', 'message-1']);
		adapter.patch('message.message-1', { guild_id: 'guild-1' }, ['message.channel-1', 'message-1']);

		assert.equal(adapter.storage.has('message'), false);
		assert.equal(adapter.storage.get('message.guild-1')?.size, 1);
		assert.deepEqual(adapter.get('message.message-1'), {
			id: 'message-1',
			guild_id: 'guild-1',
			channel_id: 'channel-1',
		});
		assert.equal(adapter.contains('message.channel-1', 'message-1'), true);

		adapter.remove('message.message-1');
		assert.equal(adapter.get('message.message-1'), null);
		assert.equal(adapter.contains('message.channel-1', 'message-1'), false);
		assert.equal(adapter.storage.size, 0);
		assert.equal(adapter.keyToStorage.size, 0);
		assert.equal(adapter.relationships.size, 0);
	});

	test('preserves distinct physical and relationship message IDs', () => {
		const adapter = new LimitedMemoryAdapter();
		adapter.set('message.physical-id', { id: 'physical-id', guild_id: 'guild-1', channel_id: 'channel-1' }, [
			'message.channel-1',
			'relationship-id',
		]);

		assert.deepEqual(adapter.keys('message.channel-1'), ['message.physical-id']);
		assert.deepEqual(adapter.getToRelationship('message.channel-1'), ['relationship-id']);

		adapter.removeToRelationship('message.channel-1', 'relationship-id');
		assert.equal(adapter.get('message.physical-id'), null);
		assert.equal(adapter.count('message.channel-1'), 0);
		assert.equal(adapter.keyToStorage.size, 0);

		adapter.set('message.physical-id', { id: 'physical-id', guild_id: 'guild-1', channel_id: 'channel-1' }, [
			'message.channel-1',
			'relationship-id',
		]);
		adapter.removeRelationship('message.channel-1');
		assert.equal(adapter.get('message.physical-id'), null);
		assert.equal(adapter.relationships.size, 0);
	});

	test('cleans message indexes and relationships when their bucket evicts them', () => {
		const adapter = new LimitedMemoryAdapter({ message: { limit: 1 } });
		adapter.set('message.message-1', { id: 'message-1', guild_id: 'guild-1', channel_id: 'channel-1' }, [
			'message.channel-1',
			'message-1',
		]);
		adapter.set('message.message-2', { id: 'message-2', guild_id: 'guild-1', channel_id: 'channel-1' }, [
			'message.channel-1',
			'message-2',
		]);

		assert.equal(adapter.get('message.message-1'), null);
		assert.equal(adapter.contains('message.channel-1', 'message-1'), false);
		assert.equal(adapter.get('message.message-2') !== null, true);
		assert.equal(adapter.contains('message.channel-1', 'message-2'), true);
		assert.equal(adapter.keyToStorage.size, 1);
	});

	test('cleans message indexes and relationships when they expire', () => {
		vi.useFakeTimers();
		try {
			const adapter = new LimitedMemoryAdapter({ message: { expire: 100 } });
			adapter.set('message.message-1', { id: 'message-1', guild_id: 'guild-1', channel_id: 'channel-1' }, [
				'message.channel-1',
				'message-1',
			]);

			vi.advanceTimersByTime(100);

			assert.equal(adapter.get('message.message-1'), null);
			assert.equal(adapter.contains('message.channel-1', 'message-1'), false);
			assert.equal(adapter.storage.size, 0);
			assert.equal(adapter.keyToStorage.size, 0);
			assert.equal(adapter.relationships.size, 0);
		} finally {
			vi.useRealTimers();
		}
	});

	test('flush disposes all limited collection timers', () => {
		vi.useFakeTimers();
		try {
			const adapter = new LimitedMemoryAdapter({ default: { expire: 100 } });
			adapter.set(...channelWrite('guild-1'));
			assert.equal(vi.getTimerCount(), 1);
			adapter.flush();
			assert.equal(vi.getTimerCount(), 0);
		} finally {
			vi.useRealTimers();
		}
	});

	test.each(['decode', 'encode'] as const)('a failed patch does not refresh expiration when %s throws', failure => {
		vi.useFakeTimers();
		try {
			let reject = false;
			const adapter = new LimitedMemoryAdapter({
				default: { expire: 100 },
				encode(data) {
					if (reject && failure === 'encode') throw new Error('encode failed');
					return data;
				},
				decode(data) {
					if (reject && failure === 'decode') throw new Error('decode failed');
					return data;
				},
			});
			adapter.set(...channelWrite('guild-1', 'old'));
			vi.advanceTimersByTime(80);

			reject = true;
			expect(() => adapter.patch(...channelWrite('guild-1', 'new'))).toThrow(`${failure} failed`);
			vi.advanceTimersByTime(21);

			assert.equal(adapter.storage.size, 0);
			assert.equal(adapter.contains('channel.guild-1', 'channel-1'), false);
		} finally {
			vi.useRealTimers();
		}
	});

	test('does not retain a value or relationship when its limit rejects it', () => {
		const adapter = new LimitedMemoryAdapter({ default: { limit: 0 } });
		adapter.set(...channelWrite('guild-1'));
		assert.equal(adapter.storage.size, 0);
		assert.equal(adapter.keyToStorage.size, 0);
		assert.equal(adapter.contains('channel.guild-1', 'channel-1'), false);
	});

	test.each([
		['root', 'custom', { id: 'entry-1', guild_id: 'ignored' }],
		['guild related', 'custom.guild-1', { id: 'entry-1', guild_id: 'guild-1' }],
	] as const)('evicts custom %s relationships from their owning bucket', (_label, to, first) => {
		const adapter = new LimitedMemoryAdapter({ default: { limit: 1 } });
		adapter.set('custom.entry-1', first, [to, 'entry-1']);
		adapter.set('custom.entry-2', { ...first, id: 'entry-2' }, [to, 'entry-2']);

		assert.equal(adapter.get('custom.entry-1'), null);
		assert.equal(adapter.contains(to, 'entry-1'), false);
		assert.equal(adapter.contains(to, 'entry-2'), true);
	});

	test('stores empty array resources in the relationship-owned bucket', () => {
		const adapter = new LimitedMemoryAdapter();
		adapter.set('overwrite.channel-1', [], ['overwrite.guild-1', 'channel-1']);
		assert.deepEqual(adapter.get('overwrite.channel-1'), []);
		assert.equal(adapter.contains('overwrite.guild-1', 'channel-1'), true);
	});

	test('message removal does not decode its stored value', () => {
		let rejectDecode = false;
		const adapter = new LimitedMemoryAdapter({
			encode: data => data,
			decode(data) {
				if (rejectDecode) throw new Error('decode failed');
				return data;
			},
		});
		adapter.set('message.message-1', { id: 'message-1', guild_id: 'guild-1', channel_id: 'channel-1' }, [
			'message.channel-1',
			'message-1',
		]);

		rejectDecode = true;
		adapter.remove('message.message-1');
		assert.equal(adapter.contains('message.channel-1', 'message-1'), false);
	});

	test('reads honor a resource that overrides how it keys entries', async () => {
		class PrefixedUsers extends Users {
			override hashId(id: string) {
				return `${this.namespace}.custom-${id}`;
			}
		}
		class PrefixedBans extends Bans {
			override hashGuildId(guild: string, id: string) {
				return `${this.namespace}.${guild}.custom-${id}`;
			}
		}
		const client: any = {};
		const cache = new Cache(0, new MemoryAdapter(), {}, client);
		client.cache = cache;
		cache.users = new PrefixedUsers(cache, client);
		cache.bans = new PrefixedBans(cache, client);
		const user = apiUser({ id: 'user-1', username: 'socram' });

		await cache.users.set(CacheFrom.Rest, user.id, user);
		await cache.bans.set(CacheFrom.Rest, user.id, 'guild-1', { user, reason: 'spam' });

		assert.equal((await cache.users.get(user.id))?.username, 'socram');
		assert.deepEqual(await cache.users.bulkRaw([user.id]), [user]);
		assert.equal((await cache.bans.get(user.id, 'guild-1'))?.reason, 'spam');
		assert.equal((await cache.bans.bulk([user.id], 'guild-1')).length, 1);
		assert.equal((await cache.bans.values('guild-1')).length, 1);
	});

	test('reads go through a patched MemoryAdapter get and bulkGet', async () => {
		const client: any = {};
		const adapter = new MemoryAdapter();
		const cache = new Cache(0, adapter, {}, client);
		client.cache = cache;
		const user = apiUser({ id: 'user-1' });
		await cache.users!.set(CacheFrom.Rest, user.id, user);
		await cache.roles!.set(CacheFrom.Rest, 'role-1', 'guild-1', {
			id: 'role-1',
			name: 'mods',
			permissions: '0',
		} as never);
		const get = vi.spyOn(adapter, 'get');
		const bulkGet = vi.spyOn(adapter, 'bulkGet');

		await cache.users!.get(user.id);
		await cache.roles!.get('role-1');
		await cache.users!.bulk([user.id]);
		await cache.roles!.bulk(['role-1']);

		expect(get.mock.calls.map(([key]) => key)).toEqual(['user.user-1', 'role.role-1']);
		expect(bulkGet.mock.calls.map(([keys]) => keys)).toEqual([['user.user-1'], ['role.role-1']]);
	});

	test('guild values read the same entries whether or not the adapter is patched', async () => {
		class PrefixedRoles extends Roles {
			override hashId(id: string) {
				return `${this.namespace}.custom-${id}`;
			}
		}
		const read = async (patch: boolean) => {
			const client: any = {};
			const adapter = new MemoryAdapter();
			if (patch) adapter.bulkGet = adapter.bulkGet.bind(adapter);
			const cache = new Cache(0, adapter, {}, client);
			client.cache = cache;
			cache.roles = new PrefixedRoles(cache, client);
			await cache.roles.set(CacheFrom.Rest, 'role-1', 'guild-1', {
				id: 'role-1',
				name: 'mods',
				permissions: '0',
			} as never);
			return (await cache.roles.values('guild-1')).map(role => role.id);
		};

		expect(await read(false)).toEqual(await read(true));
	});

	test('message cache stores authors so transformed messages can be read back', async () => {
		const client: any = {};
		const cache = new Cache(0, new MemoryAdapter(), {}, client);
		client.cache = cache;
		const message = {
			attachments: [],
			author: { avatar: null, discriminator: '0001', id: 'user-1', username: 'socram' },
			channel_id: 'channel-1',
			components: [],
			content: 'hello',
			edited_timestamp: null,
			embeds: [],
			flags: 0,
			id: 'message-1',
			mention_everyone: false,
			mention_roles: [],
			mentions: [],
			pinned: false,
			timestamp: new Date(0).toISOString(),
			tts: false,
			type: 0,
		};

		await cache.messages?.set(CacheFrom.Rest, message.id, message.channel_id, message);
		const cachedMessage = await cache.messages?.get(message.id);
		const rawMessage = await cache.messages?.raw(message.id);
		assert.equal(cachedMessage?.author.id, message.author.id);
		assert.equal(rawMessage?.user_id, message.author.id);
		assert.equal(await cache.users?.raw(message.author.id), message.author as APIUser);
	});
});

describe.each(adapterKinds)('gateway actor hydration with %s', kind => {
	function createCache(disabledCache: DisabledCache = {}) {
		const client = new Client();
		client.setServices({ cache: { adapter: createTestAdapter(kind), disabledCache } });
		return client.cache;
	}

	test.each([
		InteractionType.ApplicationCommand,
		InteractionType.ApplicationCommandAutocomplete,
		InteractionType.MessageComponent,
		InteractionType.ModalSubmit,
	])('merges actor data without persisting channel permissions for interaction type %s', async type => {
		const cache = createCache();
		const user = apiUser({ avatar: 'existing-avatar' });
		await cache.members?.set(CacheFrom.Test, user.id, 'guild-1', {
			...apiMember({ user, nick: 'old-nick' }),
			deaf: true,
			mute: true,
		});
		const packet = {
			t: 'INTERACTION_CREATE',
			d: {
				type,
				guild_id: 'guild-1',
				member: {
					user: { id: user.id, username: 'updated' },
					roles: ['role-1'],
					nick: null,
					permissions: '8',
				},
			},
		};
		const original = structuredClone(packet);

		await cache.onPacket(packet as never);

		expect(await cache.members?.raw(user.id, 'guild-1')).toMatchObject({
			user: { id: user.id, username: 'updated', avatar: 'existing-avatar' },
			roles: ['role-1'],
			nick: null,
			deaf: true,
			mute: true,
		});
		expect(await cache.members?.get(user.id, 'guild-1')).not.toHaveProperty('permissions');
		expect(packet).toEqual(original);
	});

	test('hydrates DM users without creating a guild member and accepts actorless pings', async () => {
		const cache = createCache();
		const interaction = chatInputInteraction({ name: 'probe', guildId: null });

		await cache.onPacket({ t: 'INTERACTION_CREATE', d: interaction } as never);
		await cache.onPacket({ t: 'INTERACTION_CREATE', d: { type: InteractionType.Ping } } as never);

		expect(await cache.users?.raw(interaction.user!.id)).toMatchObject(interaction.user!);
		expect(await cache.members?.count('*')).toBe(0);
		expect(await cache.users?.count()).toBe(1);
	});

	test.each([
		{ disabled: { users: true }, users: 0, members: 1 },
		{ disabled: { members: true }, users: 1, members: 0 },
		{ disabled: { onPacket: true }, users: 0, members: 0 },
	])('respects disabled resources: $disabled', async ({ disabled, users, members }) => {
		const cache = createCache(disabled);
		const interaction = chatInputInteraction({ name: 'probe', guildId: 'guild-1' });

		await cache.onPacket({ t: 'INTERACTION_CREATE', d: interaction } as never);

		expect((await cache.users?.count()) ?? 0).toBe(users);
		expect((await cache.members?.count('guild-1')) ?? 0).toBe(members);
	});

	test('applies each resource filter independently with gateway provenance', async () => {
		const cache = createCache();
		const interaction = chatInputInteraction({ name: 'probe', guildId: 'guild-1' });
		const userId = interaction.member!.user.id;
		const userFilter = vi.fn(() => false);
		const memberFilter = vi.fn((data: { user?: APIUser }) => Boolean(data.user?.id));
		cache.users!.filter = userFilter;
		cache.members!.filter = memberFilter;

		await cache.onPacket({ t: 'INTERACTION_CREATE', d: interaction } as never);

		expect(await cache.users?.count()).toBe(0);
		expect(await cache.members?.count('guild-1')).toBe(1);
		expect(userFilter).toHaveBeenCalledWith(interaction.member!.user, userId, CacheFrom.Gateway);
		expect(memberFilter).toHaveBeenCalledWith(
			expect.not.objectContaining({ permissions: expect.anything() }),
			userId,
			'guild-1',
			CacheFrom.Gateway,
		);
		expect(memberFilter).toHaveBeenCalledWith(
			expect.objectContaining({ user: interaction.member!.user }),
			userId,
			'guild-1',
			CacheFrom.Gateway,
		);
	});

	test.each(['MESSAGE_CREATE', 'MESSAGE_UPDATE'] as const)(
		'%s hydrates the author and member when messages are disabled',
		async t => {
			const cache = createCache({ messages: true });
			const message = apiMessage({ guildId: 'guild-1' });
			const { user: _user, ...member } = apiMember({ user: message.author, nick: 'author-nick' });

			await cache.onPacket({ t, d: { ...message, member } } as never);

			expect(await cache.users?.raw(message.author.id)).toMatchObject(message.author);
			expect(await cache.members?.get(message.author.id, 'guild-1')).toMatchObject({
				user: { id: message.author.id },
				nick: 'author-nick',
			});
			expect(cache.messages).toBeUndefined();
		},
	);

	test('partial message updates preserve the author and member already cached', async () => {
		const cache = createCache();
		const message = apiMessage({ guildId: 'guild-1', content: 'old' });
		const { user: _user, ...member } = apiMember({ user: message.author });
		await cache.onPacket({ t: 'MESSAGE_CREATE', d: { ...message, member } } as never);

		await cache.onPacket({
			t: 'MESSAGE_UPDATE',
			d: { id: message.id, channel_id: message.channel_id, content: 'new' },
		} as never);

		expect(await cache.messages?.get(message.id)).toMatchObject({
			content: 'new',
			author: { id: message.author.id },
		});
		expect(await cache.members?.get(message.author.id, 'guild-1')).toMatchObject({ user: { id: message.author.id } });
	});

	test.each(['MESSAGE_CREATE', 'MESSAGE_UPDATE'] as const)(
		'%s merges mentioned members independently of message caching and author presence',
		async t => {
			const cache = createCache({ messages: true });
			const mentioned = apiUser({ avatar: 'existing-avatar' });
			const userOnly = apiUser();
			await cache.members?.set(CacheFrom.Test, mentioned.id, 'guild-1', {
				...apiMember({ user: mentioned }),
				mute: true,
			});
			const packet = {
				t,
				d: {
					id: 'message-1',
					channel_id: 'channel-1',
					guild_id: 'guild-1',
					mentions: [{ id: mentioned.id, username: 'updated', member: { nick: null, roles: ['role-1'] } }, userOnly],
				},
			};
			const original = structuredClone(packet);

			await cache.onPacket(packet as never);

			expect(await cache.members?.raw(mentioned.id, 'guild-1')).toMatchObject({
				user: { id: mentioned.id, username: 'updated', avatar: 'existing-avatar' },
				mute: true,
				roles: ['role-1'],
				nick: null,
			});
			expect(await cache.users?.raw(mentioned.id)).not.toHaveProperty('member');
			expect(await cache.users?.raw(userOnly.id)).toMatchObject(userOnly);
			expect(await cache.members?.count('guild-1')).toBe(1);
			expect(packet).toEqual(original);
		},
	);

	test.each([
		InteractionType.ApplicationCommand,
		InteractionType.ApplicationCommandAutocomplete,
		InteractionType.MessageComponent,
		InteractionType.ModalSubmit,
	])('merges resolved users and members for interaction type %s without storing permissions', async type => {
		const cache = createCache();
		const actor = apiUser({ username: 'actor' });
		const target = apiUser({ avatar: 'target-avatar' });
		await cache.members?.set(CacheFrom.Test, target.id, 'guild-1', {
			...apiMember({ user: target }),
			deaf: true,
			mute: true,
		});
		const interaction = {
			...chatInputInteraction({ name: 'probe', guildId: 'guild-1', user: actor }),
			type,
			data: {
				resolved: {
					users: {
						[target.id]: { id: target.id, username: 'resolved-target' },
						[actor.id]: { ...actor, username: 'resolved-actor' },
					},
					members: { [target.id]: { nick: null, roles: ['role-1'], permissions: '8' } },
				},
			},
		};
		const original = structuredClone(interaction);

		await cache.onPacket({ t: 'INTERACTION_CREATE', d: interaction } as never);

		expect(await cache.members?.raw(target.id, 'guild-1')).toMatchObject({
			user: { id: target.id, username: 'resolved-target', avatar: 'target-avatar' },
			deaf: true,
			mute: true,
			nick: null,
			roles: ['role-1'],
		});
		expect(await cache.members?.get(target.id, 'guild-1')).not.toHaveProperty('permissions');
		expect(await cache.users?.raw(actor.id)).toMatchObject({ username: 'actor' });
		expect(interaction).toEqual(original);
	});

	test('hydrates authors and mentions from a resolved context-menu message', async () => {
		const cache = createCache({ messages: true });
		const mentioned = apiUser();
		const target = { ...apiMessage({ guildId: 'guild-1' }), mentions: [mentioned] };
		const interaction = messageCommandInteraction({ name: 'probe', guildId: 'guild-1', target });
		const original = structuredClone(interaction);

		await cache.onPacket({ t: 'INTERACTION_CREATE', d: interaction } as never);

		expect(await cache.users?.raw(target.author.id)).toMatchObject(target.author);
		expect(await cache.users?.raw(mentioned.id)).toMatchObject(mentioned);
		expect(interaction).toEqual(original);
	});

	test.each(['MESSAGE_REACTION_ADD', 'TYPING_START', 'VOICE_STATE_UPDATE'] as const)(
		'%s hydrates received members without message or voice-state caching and ignores ID-only actors',
		async t => {
			const cache = createCache({ messages: true, voiceStates: true });
			const member = apiMember({ nick: 'observed' });
			const packet = {
				t,
				d: { user_id: member.user.id, guild_id: 'guild-1', channel_id: 'channel-1', member },
			};
			const original = structuredClone(packet);

			await cache.onPacket(packet as never);
			await cache.onPacket({ t, d: { user_id: 'unknown', guild_id: 'guild-1', channel_id: 'channel-1' } } as never);

			expect(await cache.members?.get(member.user.id, 'guild-1')).toMatchObject({
				nick: 'observed',
				user: { id: member.user.id },
			});
			expect(await cache.users?.raw('unknown')).toBeUndefined();
			expect(await cache.users?.count()).toBe(1);
			expect(packet).toEqual(original);
		},
	);

	test('voice snapshots replace optional fields and disconnects preserve the received member', async () => {
		const cache = createCache();
		const member = apiMember();
		const state = {
			...apiVoiceState({ userId: member.user.id, channelId: 'channel-1' }),
			guild_id: 'guild-1',
		};
		await cache.onPacket({ t: 'VOICE_STATE_UPDATE', d: { ...state, self_stream: true, member } } as never);

		const { self_stream: _stream, ...nextState } = state;
		await cache.onPacket({ t: 'VOICE_STATE_UPDATE', d: nextState } as never);
		expect(await cache.voiceStates?.raw(member.user.id, 'guild-1')).not.toHaveProperty('self_stream');

		await cache.onPacket({
			t: 'VOICE_STATE_UPDATE',
			d: { ...state, channel_id: null, member: { ...member, nick: 'disconnected' } },
		} as never);

		expect(await cache.voiceStates?.raw(member.user.id, 'guild-1')).toBeFalsy();
		expect(await cache.members?.get(member.user.id, 'guild-1')).toMatchObject({
			nick: 'disconnected',
			user: { id: member.user.id },
		});
	});

	function thread(id: string, name: string, archived = false) {
		return {
			id,
			type: ChannelType.PublicThread,
			guild_id: 'guild-1',
			parent_id: 'parent-1',
			name,
			thread_metadata: { archived },
		};
	}

	async function seedThreadGuild(cache: Cache) {
		await cache.onPacket({
			t: 'GUILD_CREATE',
			d: {
				id: 'guild-1',
				name: 'guild',
				channels: [{ id: 'parent-1', type: ChannelType.GuildText, name: 'parent', permission_overwrites: [] }],
				threads: [thread('thread-stale', 'stale'), thread('thread-archived', 'archived', true)],
				members: [],
				roles: [],
			},
		} as never);
	}

	test('thread list sync upserts the synced threads with the current user thread member and prunes nothing', async () => {
		const cache = createCache();
		await seedThreadGuild(cache);
		const joined = { id: 'thread-new', user_id: 'bot', join_timestamp: '2024-01-01T00:00:00.000Z', flags: 0 };

		await cache.onPacket({
			t: 'THREAD_LIST_SYNC',
			d: {
				guild_id: 'guild-1',
				channel_ids: ['parent-1'],
				threads: [thread('thread-new', 'new'), thread('thread-renamed', 'renamed')],
				// A thread member without a thread id cannot be matched to a thread.
				members: [joined, { user_id: 'bot', join_timestamp: joined.join_timestamp, flags: 0 }],
			},
		} as never);

		expect(await cache.channels?.raw('thread-new')).toMatchObject({ name: 'new', guild_id: 'guild-1', member: joined });
		expect(await cache.channels?.raw('thread-renamed')).toMatchObject({ name: 'renamed' });
		expect(await cache.channels?.raw('thread-renamed')).not.toHaveProperty('member');
		// Threads missing from the sync may still exist on Discord (archived or hidden), so they stay cached.
		expect(await cache.channels?.raw('thread-stale')).toMatchObject({ name: 'stale' });
		expect(await cache.channels?.raw('thread-archived')).toMatchObject({ name: 'archived' });
		expect(await cache.members?.count('*')).toBe(0);
		expect(await cache.users?.count()).toBe(0);
	});

	test('thread list sync respects the channels filter and a disabled channels cache', async () => {
		const filtered = createCache();
		filtered.channels!.filter = data => data.name !== 'skipped';
		const disabled = createCache({ channels: true });
		const packet = {
			t: 'THREAD_LIST_SYNC',
			d: {
				guild_id: 'guild-1',
				threads: [thread('thread-kept', 'kept'), thread('thread-skipped', 'skipped')],
				members: [],
			},
		};

		await filtered.onPacket(packet as never);
		await disabled.onPacket(packet as never);

		expect(await filtered.channels?.raw('thread-kept')).toMatchObject({ name: 'kept' });
		expect(await filtered.channels?.raw('thread-skipped')).toBeFalsy();
		expect(disabled.channels).toBeUndefined();
		expect(await disabled.members?.count('*')).toBe(0);
		expect(await disabled.users?.count()).toBe(0);
	});

	test('thread members updates merge the carried members and users without touching threads or presences', async () => {
		const cache = createCache();
		await seedThreadGuild(cache);
		await cache.onPacket({ t: 'THREAD_UPDATE', d: { ...thread('thread-stale', 'stale'), member_count: 1 } } as never);
		const member = apiMember({ nick: 'carried' });
		await cache.members?.set(CacheFrom.Test, member.user.id, 'guild-1', {
			...apiMember({ user: member.user }),
			pending: true,
		});
		const added = (threadId: string, carried?: typeof member) => ({
			id: threadId,
			user_id: carried?.user.id ?? 'bare',
			join_timestamp: '2024-01-01T00:00:00.000Z',
			flags: 0,
			member: carried,
			presence: carried ? { user: { id: carried.user.id }, status: 'online', activities: [], client_status: {} } : null,
		});
		const other = apiMember();
		const packets = [
			{
				t: 'THREAD_MEMBERS_UPDATE',
				d: {
					id: 'thread-stale',
					guild_id: 'guild-1',
					member_count: 3,
					added_members: [added('thread-stale', member), added('thread-stale')],
				},
			},
			{
				t: 'THREAD_MEMBERS_UPDATE',
				d: {
					id: 'thread-unknown',
					guild_id: 'guild-1',
					member_count: 2,
					added_members: [added('thread-unknown', other)],
				},
			},
			{
				t: 'THREAD_MEMBERS_UPDATE',
				d: { id: 'thread-stale', guild_id: 'guild-1', member_count: 2, removed_member_ids: [other.user.id] },
			},
		];
		const original = structuredClone(packets);

		for (const packet of packets) await cache.onPacket(packet as never);

		expect(await cache.members?.raw(member.user.id, 'guild-1')).toMatchObject({
			nick: 'carried',
			pending: true,
			user: member.user,
		});
		expect(await cache.users?.raw(member.user.id)).toMatchObject(member.user);
		// The carried member is cached even when the thread is not; removals say nothing about guild membership.
		expect(await cache.members?.raw(other.user.id, 'guild-1')).toMatchObject({ user: other.user });
		expect(await cache.users?.raw('bare')).toBeFalsy();
		expect(await cache.users?.count()).toBe(2);
		expect(await cache.channels?.raw('thread-unknown')).toBeFalsy();
		expect((await cache.channels?.raw('thread-stale')) as { member_count?: number }).toMatchObject({ member_count: 1 });
		expect(await cache.presences?.count('guild-1')).toBe(0);
		expect(packets).toEqual(original);
	});

	test.each([
		{ disabled: { users: true }, users: 0, members: 1 },
		{ disabled: { members: true }, users: 1, members: 0 },
		{ disabled: { onPacket: true }, users: 0, members: 0 },
	])('thread members updates respect disabled resources: $disabled', async ({ disabled, users, members }) => {
		const cache = createCache(disabled);
		const member = apiMember();

		await cache.onPacket({
			t: 'THREAD_MEMBERS_UPDATE',
			d: {
				id: 'thread-1',
				guild_id: 'guild-1',
				member_count: 1,
				added_members: [
					{ id: 'thread-1', user_id: member.user.id, join_timestamp: '2024-01-01T00:00:00.000Z', flags: 0, member },
				],
			},
		} as never);

		expect((await cache.users?.count()) ?? 0).toBe(users);
		expect((await cache.members?.count('guild-1')) ?? 0).toBe(members);
	});

	test('member joins and leaves keep the cached guild member count current when tracking is on', async () => {
		const cache = createCache();
		const member = apiMember();
		await cache.onPacket({
			t: 'GUILD_CREATE',
			d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: 10 },
		} as never);

		await cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...member, guild_id: 'guild-1' } } as never);
		expect((await cache.guilds?.get('guild-1'))?.memberCount).toBe(10);

		cache.trackMemberCount = true;
		await cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { user: member.user, guild_id: 'guild-1' } } as never);
		await cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...member, guild_id: 'guild-1' } } as never);
		await cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...member, guild_id: 'guild-1' } } as never);
		expect((await cache.guilds?.get('guild-1'))?.memberCount).toBe(11);

		await cache.onPacket({ t: 'GUILD_MEMBER_UPDATE', d: { ...member, guild_id: 'guild-1', nick: 'renamed' } } as never);
		await cache.onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'renamed guild' } } as never);
		expect((await cache.guilds?.get('guild-1'))?.memberCount).toBe(11);

		await cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { user: member.user, guild_id: 'guild-1' } } as never);
		await cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { user: member.user, guild_id: 'guild-2' } } as never);
		expect((await cache.guilds?.get('guild-1'))?.memberCount).toBe(10);
		expect(await cache.guilds?.raw('guild-2')).toBeUndefined();

		await cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...member, guild_id: 'guild-3' } } as never);
		expect(await cache.guilds?.raw('guild-3')).toBeUndefined();
	});

	function createSlowTrackingClient(atomic = true) {
		const memory = createTestAdapter(kind);
		// Yield to the event loop on every call, like a networked adapter would.
		const adapter = new Proxy(memory, {
			get(target, key) {
				if (key === 'isAsync') return true;
				if (key === 'increment' && !atomic) return undefined;
				const value = Reflect.get(target, key);
				if (typeof value !== 'function') return value;
				return async (...args: unknown[]) => {
					await new Promise(resolve => setTimeout(resolve, 0));
					return value.apply(target, args);
				};
			},
		});
		const client = new Client();
		client.setServices({ cache: { adapter, trackMemberCount: true } });
		return client;
	}

	test.each(['disabled', 'unrelated', 'ordered'] as const)(
		'keeps synchronous callback failures as promise rejections on the %s path',
		async path => {
			const cache = createCache();
			cache.trackMemberCount = path !== 'disabled';
			const packet =
				path === 'ordered'
					? { t: 'GUILD_UPDATE', d: { id: 'guild-1' } }
					: { t: 'TYPING_START', d: { guild_id: 'guild-1' } };
			const error = new Error('callback failed');
			const result = cache.withGuildWriteOrder(packet as never, 'payload', () => {
				throw error;
			});
			await expect(result).rejects.toBe(error);
			await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
			expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
		},
	);

	test('tracking uses the atomic capability without fetching and patching the guild', async () => {
		const cache = createCache();
		cache.trackMemberCount = true;
		await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10, name: 'preserved' } } as never);
		const raw = vi.spyOn(cache.guilds!, 'raw');
		const patch = vi.spyOn(cache.guilds!, 'patch');
		const increment = vi.spyOn(cache.adapter, 'increment');
		try {
			await cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { guild_id: 'guild-1', user: apiUser() } } as never);
			expect(increment).toHaveBeenCalledExactlyOnceWith('guild.guild-1', 'member_count', -1, { min: 0 });
			expect(raw).not.toHaveBeenCalled();
			expect(patch).not.toHaveBeenCalled();
			expect(await cache.guilds?.raw('guild-1')).toMatchObject({ member_count: 9, name: 'preserved' });
		} finally {
			raw.mockRestore();
			patch.mockRestore();
			increment.mockRestore();
		}
	});

	test('custom guild filters receive the resulting count and can veto increments', async () => {
		const cache = createCache();
		cache.trackMemberCount = true;
		await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
		const filter = vi
			.spyOn(cache.guilds!, 'filter')
			.mockImplementation(
				data => 'member_count' in data && typeof data.member_count === 'number' && data.member_count <= 10,
			);
		const increment = vi.spyOn(cache.adapter, 'increment');
		try {
			await cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...apiMember(), guild_id: 'guild-1' } } as never);
			expect(filter).toHaveBeenLastCalledWith({ member_count: 11 }, 'guild-1', CacheFrom.Gateway);
			expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
			await cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { user: apiUser(), guild_id: 'guild-1' } } as never);
			expect(filter).toHaveBeenLastCalledWith({ member_count: 9 }, 'guild-1', CacheFrom.Gateway);
			expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(9);
			expect(increment).not.toHaveBeenCalled();
		} finally {
			filter.mockRestore();
			increment.mockRestore();
		}
	});

	test.each(['missing', 'failure'] as const)(
		'does not retry an atomic %s through the compatibility path',
		async outcome => {
			const cache = createCache();
			cache.trackMemberCount = true;
			await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
			const raw = vi.spyOn(cache.guilds!, 'raw');
			const patch = vi.spyOn(cache.guilds!, 'patch');
			const increment = vi.spyOn(cache.adapter, 'increment').mockImplementation(() => {
				if (outcome === 'failure') throw new Error('increment failed');
				return undefined;
			});
			try {
				const removal = cache.onPacket({
					t: 'GUILD_MEMBER_REMOVE',
					d: { guild_id: 'guild-1', user: apiUser() },
				} as never);
				if (outcome === 'failure') await expect(removal).rejects.toThrow('increment failed');
				else await removal;
				expect(increment).toHaveBeenCalledOnce();
				expect(raw).not.toHaveBeenCalled();
				expect(patch).not.toHaveBeenCalled();
				// Failure releases the guild queue for a subsequent write.
				await cache.onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'still writable' } } as never);
				expect(await cache.guilds?.raw('guild-1')).toMatchObject({ member_count: 10, name: 'still writable' });
			} finally {
				raw.mockRestore();
				patch.mockRestore();
				increment.mockRestore();
			}
		},
	);

	test.each([true, false])('concurrent joins and leaves preserve the count (atomic: %s)', async atomic => {
		const cache = createSlowTrackingClient(atomic).cache;
		await cache.onPacket({
			t: 'GUILD_CREATE',
			d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: 10 },
		} as never);

		const joined = Array.from({ length: 5 }, () => apiMember());
		await Promise.all(
			joined.map(member => cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...member, guild_id: 'guild-1' } } as never)),
		);
		await Promise.all(
			joined
				.slice(0, 2)
				.map(member =>
					cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { user: member.user, guild_id: 'guild-1' } } as never),
				),
		);

		expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(13);

		// A GUILD_CREATE that arrives after a join already counts that member.
		const late = apiMember();
		await Promise.all([
			cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...late, guild_id: 'guild-1' } } as never),
			cache.onPacket({
				t: 'GUILD_CREATE',
				d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: 20 },
			} as never),
		]);
		expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(20);

		// Being removed from a guild sends the bot's own member removal right before GUILD_DELETE.
		await Promise.all([
			cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { user: joined[4].user, guild_id: 'guild-1' } } as never),
			cache.onPacket({ t: 'GUILD_DELETE', d: { id: 'guild-1' } } as never),
		]);
		expect(await cache.guilds?.raw('guild-1')).toBeUndefined();
	});

	test('keeps a forwarded client writable while the original guild queue is blocked', async () => {
		const first = createSlowTrackingClient();
		const second = createSlowTrackingClient();
		await first.cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
		await second.cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 20 } } as never);
		let release!: () => void;
		let entered!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const started = new Promise<void>(resolve => {
			entered = resolve;
		});
		const increment = first.cache.guilds!.incrementMemberCount.bind(first.cache.guilds);
		const incrementSpy = vi
			.spyOn(first.cache.guilds!, 'incrementMemberCount')
			.mockImplementation(async (from, id, delta) => {
				if (delta === 1) {
					entered();
					await gate;
				}
				return increment(from, id, delta);
			});
		const packet = { t: 'GUILD_MEMBER_ADD', d: { ...apiMember(), guild_id: 'guild-1' } } as never;
		const joining = first.cache.onPacket(packet);
		const runEvent = first.events.runEvent.bind(first.events);
		const forward = vi.spyOn(first.events, 'runEvent').mockImplementation(async (...args) => {
			await second.events.runEvent(args[0], second, args[2], args[3], args[4]);
			return runEvent(...args);
		});
		let forwarded: Promise<void> | undefined;
		try {
			await started;
			forwarded = first.events.execute(packet, first as never, 0);
			await vi.waitFor(async () => {
				expect((await second.cache.guilds?.raw('guild-1'))?.member_count).toBe(21);
			});
			expect((await first.cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
		} finally {
			release();
			await Promise.all([joining, forwarded]);
			forward.mockRestore();
			incrementSpy.mockRestore();
		}
		expect((await first.cache.guilds?.raw('guild-1'))?.member_count).toBe(12);
	});

	test('drains a failed member packet before applying its next snapshot without blocking other guilds', async () => {
		const client = createSlowTrackingClient();
		const cache = client.cache;
		await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
		let release!: () => void;
		let entered!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const started = new Promise<void>(resolve => {
			entered = resolve;
		});
		const increment = cache.guilds!.incrementMemberCount.bind(cache.guilds);
		const incrementSpy = vi.spyOn(cache.guilds!, 'incrementMemberCount').mockImplementation(async (from, id, delta) => {
			if (id === 'guild-1' && delta === 1) {
				entered();
				await gate;
			}
			return increment(from, id, delta);
		});
		const error = new Error('member write failed');
		const memberSpy = vi.spyOn(cache.members!, 'set').mockRejectedValueOnce(error);
		let failure: unknown;
		const joining = cache
			.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...apiMember(), guild_id: 'guild-1' } } as never)
			.catch(reason => {
				failure = reason;
			});
		let snapshot: Promise<void> | undefined;
		try {
			await started;
			snapshot = cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 20 } } as never);
			await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-2', member_count: 30 } } as never);
			expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
			expect((await cache.guilds?.raw('guild-2'))?.member_count).toBe(30);
		} finally {
			release();
			await Promise.all([joining, snapshot]);
			incrementSpy.mockRestore();
			memberSpy.mockRestore();
		}
		expect(failure).toBe(error);
		expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(20);
	});

	test('drains the cache phase when a concurrent collector filter rejects', async () => {
		const client = createSlowTrackingClient();
		const cache = client.cache;
		await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
		let release!: () => void;
		let entered!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const started = new Promise<void>(resolve => {
			entered = resolve;
		});
		const increment = cache.guilds!.incrementMemberCount.bind(cache.guilds);
		const incrementSpy = vi.spyOn(cache.guilds!, 'incrementMemberCount').mockImplementation(async (from, id, delta) => {
			if (delta === 1) {
				entered();
				await gate;
			}
			return increment(from, id, delta);
		});
		const error = new Error('collector filter failed');
		const onFail = vi.fn();
		client.events.onFail = onFail;
		client.collectors.create({
			event: 'guildMemberAdd',
			async filter() {
				await started;
				throw error;
			},
			run() {},
		});
		const joining = client.events.execute(
			{ t: 'GUILD_MEMBER_ADD', d: { ...apiMember(), guild_id: 'guild-1' } } as never,
			client as never,
			0,
		);
		let snapshot: Promise<void> | undefined;
		try {
			await started;
			snapshot = cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 20 } } as never);
			await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-2', member_count: 30 } } as never);
			expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
		} finally {
			release();
			await Promise.all([joining, snapshot]);
			incrementSpy.mockRestore();
		}
		expect(onFail).toHaveBeenCalledExactlyOnceWith('GUILD_MEMBER_ADD', error);
		expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(20);
	});

	test.each(['GUILD_MEMBER_UPDATE', 'GUILD_MEMBERS_CHUNK'] as const)(
		'a %s applies after the join that arrived before it',
		async name => {
			const client = createSlowTrackingClient();
			const cache = client.cache;
			await cache.onPacket({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
			let release!: () => void;
			let entered!: () => void;
			const gate = new Promise<void>(resolve => {
				release = resolve;
			});
			const started = new Promise<void>(resolve => {
				entered = resolve;
			});
			const increment = cache.guilds!.incrementMemberCount.bind(cache.guilds);
			let calls = 0;
			// Hold the first join so the next packets of this guild arrive while its cache phase is pending.
			const incrementSpy = vi.spyOn(cache.guilds!, 'incrementMemberCount').mockImplementation(async (...args) => {
				if (calls++ === 0) {
					entered();
					await gate;
				}
				return increment(...args);
			});
			const member = apiMember();
			const updated = { ...member, guild_id: 'guild-1', nick: 'verified' };
			const writes: Promise<void>[] = [];
			try {
				writes.push(cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...apiMember(), guild_id: 'guild-1' } } as never));
				await started;
				writes.push(
					cache.onPacket({ t: 'GUILD_MEMBER_ADD', d: { ...member, guild_id: 'guild-1' } } as never),
					cache.onPacket(
						name === 'GUILD_MEMBER_UPDATE'
							? ({ t: name, d: updated } as never)
							: ({
									t: name,
									d: { guild_id: 'guild-1', members: [updated], chunk_index: 0, chunk_count: 1 },
								} as never),
					),
				);
			} finally {
				release();
				await Promise.all(writes);
				incrementSpy.mockRestore();
			}
			expect(await cache.members?.raw(member.user.id, 'guild-1')).toMatchObject({ nick: 'verified' });
			expect((await cache.guilds?.raw('guild-1'))?.member_count).toBe(12);
		},
	);

	test('a member removal keeps its place ahead of a later guild snapshot while its event hook awaits', async () => {
		const client = createSlowTrackingClient();
		const member = apiMember();
		await client.cache.onPacket({
			t: 'GUILD_CREATE',
			d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: 10 },
		} as never);
		await client.cache.members?.set(CacheFrom.Test, member.user.id, 'guild-1', member);
		// A listener makes the removal go through its hook, which reads the member from the cache first.
		client.events.set([createEvent({ data: { name: 'guildMemberRemove' }, run() {} }) as never]);

		await Promise.all([
			client.events.execute(
				{ t: 'GUILD_MEMBER_REMOVE', d: { user: member.user, guild_id: 'guild-1' } } as never,
				client as never,
				0,
			),
			client.events.execute(
				{
					t: 'GUILD_CREATE',
					d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: 9 },
				} as never,
				client as never,
				0,
			),
		]);

		expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(9);

		// Dispatching the same payload object twice at once must not leave the guild's writes stuck.
		const duplicate = { t: 'GUILD_MEMBER_REMOVE', d: { user: member.user, guild_id: 'guild-1' } } as never;
		await Promise.all([
			client.events.execute(duplicate, client as never, 0),
			client.events.execute(duplicate, client as never, 0),
		]);
		await client.cache.onPacket({ t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'still writable' } } as never);
		expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({ name: 'still writable', member_count: 7 });
	});
});

describe('base client runtime config cache', () => {
	test('keeps runtime config scoped per client instance', async () => {
		const clientA = new BaseClient({
			getRC: () => ({ locations: { base: 'src-a' }, intents, token: 'token-a' }),
		});
		const clientB = new BaseClient({
			getRC: () => ({ locations: { base: 'src-b' }, intents: 0, token: 'token-b' }),
		});

		const [configA, configB] = await Promise.all([clientA.getRC(), clientB.getRC()]);
		expect(configA.token).toBe('token-a');
		expect(configB.token).toBe('token-b');
		expect(configA.locations.base).toBe('src-a');
		expect(configB.locations.base).toBe('src-b');
		expect(configA.intents).toBe(intents);
		expect(configB.intents).toBe(0);
	});
});

describe('cached list pagination', () => {
	const ids = ['100', '8', '30', '9', '20', '10'];

	async function setup(asyncAdapter = false) {
		const client = new Client();
		const memory = new MemoryAdapter();
		const adapter: Adapter = asyncAdapter
			? new Proxy(memory, {
					get(target, key) {
						if (key === 'isAsync') return true;
						const value = Reflect.get(target, key);
						return typeof value === 'function' ? async (...args: unknown[]) => value.apply(target, args) : value;
					},
				})
			: memory;
		client.setServices({ cache: { adapter } });
		for (const id of ids) {
			await client.cache.members!.set(CacheFrom.Test, id, 'guild', apiMember({ user: apiUser({ id }) }));
			await client.cache.bans!.set(CacheFrom.Test, id, 'guild', { user: apiUser({ id }), reason: null });
			await client.cache.guilds!.set(CacheFrom.Test, id, { id, name: id, roles: [], emojis: [], features: [] });
		}
		return { client, adapter };
	}

	test.each([false, true])(
		'selects only the members page with ascending snowflakes (async: %s)',
		async asyncAdapter => {
			const { client, adapter } = await setup(asyncAdapter);
			const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
			const values = vi.spyOn(client.cache.members!, 'values');
			const bulk = vi.spyOn(client.cache.members!, 'bulk');
			const originalBulkGet = adapter.bulkGet.bind(adapter);
			// Deliberately return a different order than requested, as an adapter is allowed to do.
			const bulkGet = vi.spyOn(adapter, 'bulkGet').mockImplementation(keys => {
				const result = originalBulkGet(keys);
				return result instanceof Promise ? result.then(values => values.reverse()) : result.reverse();
			});
			try {
				expect((await client.members.list('guild', { limit: 3, after: '9' })).map(x => x.id)).toEqual([
					'10',
					'20',
					'30',
				]);
				expect(bulk).toHaveBeenLastCalledWith(['10', '20', '30'], 'guild');
				expect((await client.members.list('guild', { after: '9' })).map(x => x.id)).toEqual(['10']);
				expect(await client.members.list('guild', { after: '100' })).toEqual([]);
				expect(request).not.toHaveBeenCalled();
				expect(values).not.toHaveBeenCalled();
				expect(bulkGet.mock.calls.every(([keys]) => keys.length <= 3)).toBe(true);
			} finally {
				vi.restoreAllMocks();
			}
		},
	);

	test('bans select the nearest ids before the cursor, and guilds use the same ordered pagination', async () => {
		const { client } = await setup();
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		try {
			expect((await client.bans.list('guild', { before: '30', limit: 3 })).map(x => x.id)).toEqual(['9', '10', '20']);
			expect((await client.bans.list('guild', { before: '30', after: '20', limit: 3 })).map(x => x.id)).toEqual([
				'9',
				'10',
				'20',
			]);
			expect((await client.bans.list('guild', { after: '9' })).map(x => x.id)).toEqual(['10', '20', '30', '100']);
			expect((await client.guilds.list({ before: '30', limit: 2 })).map(x => x.id)).toEqual(['10', '20']);
			expect((await client.guilds.list({ limit: 2 })).map(x => x.id)).toEqual(['8', '9']);
			expect((await client.guilds.list({ with_counts: false, limit: 2 })).map(x => x.id)).toEqual(['8', '9']);
			expect((await client.guilds.list({ after: '9' })).map(x => x.id)).toEqual(['10', '20', '30', '100']);
			expect(request).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('bans and guilds apply Discord default page sizes instead of returning the whole scope', async () => {
		const client = new Client();
		const ids = Array.from({ length: 1005 }, (_, index) => String(index + 1));
		await client.cache.bans!.set(
			CacheFrom.Test,
			ids.toReversed().map(id => [id, { user: apiUser({ id }), reason: null }]),
			'guild',
		);
		for (const id of ids.slice(0, 205).toReversed()) {
			await client.cache.guilds!.set(CacheFrom.Test, id, { id, name: id, roles: [], emojis: [], features: [] });
		}
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		try {
			expect((await client.bans.list('guild', { after: '0' })).map(x => x.id)).toEqual(ids.slice(0, 1000));
			expect((await client.guilds.list({ after: '0' })).map(x => x.id)).toEqual(ids.slice(0, 200));
			expect((await client.guilds.list({ with_counts: false })).map(x => x.id)).toEqual(ids.slice(0, 200));
			expect(request).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('per-call policy overrides the client policy and REST results still populate cache', async () => {
		const { client } = await setup();
		const member = apiMember({ user: apiUser({ id: '200' }) });
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([member]);
		const query = { after: '100', limit: 2 };
		try {
			await client.members.list('guild', query, { cacheQuery: false });
			expect(request).toHaveBeenLastCalledWith('GET', '/guilds/guild/members', expect.objectContaining({ query }));
			expect(await client.cache.members!.get('200', 'guild')).toMatchObject({ id: '200' });
			client.setServices({ cache: { queries: { members: false } } });
			request.mockClear();
			await client.members.list('guild', query);
			expect(request).toHaveBeenCalledOnce();
			request.mockClear();
			expect((await client.members.list('guild', query, { cacheQuery: true })).map(x => x.id)).toEqual(['200']);
			expect(request).not.toHaveBeenCalled();
			// An omitted object key is enabled, not inherited from the previous setting.
			client.setServices({ cache: { queries: false } });
			client.setServices({ cache: { queries: { members: false } } });
			expect((await client.bans.list('guild', { limit: 1 })).map(x => x.id)).toEqual(['8']);
			client.setServices({ cache: { queries: resource => resource !== 'bans' } });
			request.mockResolvedValue([]);
			await client.bans.list('guild', { limit: 1 });
			expect(request).toHaveBeenCalledOnce();
			request.mockClear();
			expect((await client.bans.list('guild', { limit: 1 }, { cacheQuery: true })).map(x => x.id)).toEqual(['8']);
			expect(request).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('a page with an unresolvable member is answered by Discord', async () => {
		const { client } = await setup();
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		const query = { after: '9', limit: 3 };
		try {
			await client.cache.users!.remove('20');
			await client.members.list('guild', query);
			expect(request).toHaveBeenCalledOnce();
			expect(request).toHaveBeenLastCalledWith('GET', '/guilds/guild/members', expect.objectContaining({ query }));
			request.mockClear();
			// A page that does not reach the hole is still served from cache.
			expect((await client.members.list('guild', { limit: 2 })).map(x => x.id)).toEqual(['8', '9']);
			expect(request).not.toHaveBeenCalled();
			// Without a users cache no member resolves, so the same page must not come back empty.
			client.setServices({ cache: { disabledCache: { users: true } } });
			await client.members.list('guild', { limit: 2 });
			expect(request).toHaveBeenCalledOnce();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('cache policy survives service updates, rebuilds and adapter replacement', async () => {
		const { client } = await setup();
		client.setServices({ cache: { queries: false } });
		client.setServices({ cache: { disabledCache: { messages: true } } });
		client.setServices({ cache: { adapter: new LimitedMemoryAdapter() } });
		await client.cache.members!.set(CacheFrom.Test, '10', 'guild', apiMember({ user: apiUser({ id: '10' }) }));
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		try {
			await client.members.list('guild', { limit: 1 });
			expect(request).toHaveBeenCalledOnce();
			request.mockClear();
			client.setServices({ cache: { queries: true } });
			expect((await client.members.list('guild', { limit: 1 })).map(x => x.id)).toEqual(['10']);
			expect(request).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test.each([
		{ with_counts: true },
		{ shard: 0 },
		{ before: '30', after: '9' },
		{ limit: 0 },
		{ limit: 201 },
		{ limit: 1.5 },
	])('forwards non-evaluable guild queries to REST unchanged: %j', async query => {
		const { client } = await setup();
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		const readIds = vi.spyOn(client.cache.guilds!, 'getToRelationship');
		try {
			await client.guilds.list(query);
			expect(request).toHaveBeenCalledOnce();
			expect(request).toHaveBeenLastCalledWith('GET', '/users/@me/guilds', expect.objectContaining({ query }));
			// A query the cache cannot answer must not pay for reading the cached ids first.
			expect(readIds).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test.each([{ limit: 1001 }, { limit: -1 }, { limit: 1.5 }])(
		'members and bans forward invalid limits: %j',
		async query => {
			const { client } = await setup();
			const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
			try {
				await client.members.list('guild', query);
				await client.bans.list('guild', query);
				expect(request).toHaveBeenCalledTimes(2);
				expect(request.mock.calls.map(call => call[2]?.query)).toEqual([query, query]);
			} finally {
				vi.restoreAllMocks();
			}
		},
	);

	test.each([false, true])(
		'search scans raw members and selects lowest matching ids (async: %s)',
		async asyncAdapter => {
			const { client } = await setup(asyncAdapter);
			for (const [id, username, nick, global_name] of [
				['100', 'ALpha', null, null],
				['8', 'unrelated', null, 'Alpha'],
				['30', 'alpha-three', null, null],
				['9', 'unrelated', 'aLpHa nickname', null],
				['20', 'ALPHA-two', null, null],
				['10', 'contains-alpha', null, null],
			] as const) {
				await client.cache.members!.set(
					CacheFrom.Test,
					id,
					'guild',
					apiMember({ user: { ...apiUser({ id, username }), global_name }, nick }),
				);
			}
			const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
			const values = vi.spyOn(client.cache.members!, 'values');
			const userValues = vi.spyOn(client.cache.users!, 'values');
			const bulk = vi.spyOn(client.cache.members!, 'bulk');
			try {
				expect((await client.members.search('guild', { query: 'AlP', limit: 2 })).map(x => x.id)).toEqual(['9', '20']);
				expect(bulk).toHaveBeenLastCalledWith(['9', '20'], 'guild');
				expect((await client.members.search('guild', { query: 'alP' })).map(x => x.id)).toEqual(['9']);
				expect((await client.members.resolve('guild', 'alP'))?.id).toBe('9');
				expect((await client.members.search('guild', { query: 'alp', limit: 1000 })).map(x => x.id)).toEqual([
					'9',
					'20',
					'30',
					'100',
				]);
				expect(request).not.toHaveBeenCalled();
				expect(values).not.toHaveBeenCalled();
				expect(userValues).not.toHaveBeenCalled();
			} finally {
				vi.restoreAllMocks();
			}
		},
	);

	test('search policy precedence and force select REST without losing cache writes', async () => {
		const { client } = await setup();
		await client.cache.members!.set(
			CacheFrom.Test,
			'8',
			'guild',
			apiMember({ user: apiUser({ id: '8', username: 'Alpha' }) }),
		);
		const member = apiMember({ user: apiUser({ id: '200', username: 'Alpha-rest' }) });
		const query = { query: 'alp', limit: 1 };
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([member]);
		try {
			for (const policy of [false, { memberSearch: false }, (key: string) => key !== 'memberSearch']) {
				client.setServices({ cache: { queries: policy } });
				request.mockClear();
				await client.members.search('guild', query);
				expect(request).toHaveBeenCalledOnce();
				expect(request).toHaveBeenLastCalledWith(
					'GET',
					'/guilds/guild/members/search',
					expect.objectContaining({ query }),
				);
				expect(await client.cache.members!.get('200', 'guild')).toMatchObject({ id: '200' });
				request.mockClear();
				expect((await client.members.search('guild', query, { cacheQuery: true })).map(x => x.id)).toEqual(['8']);
				expect(request).not.toHaveBeenCalled();
			}
			client.setServices({ cache: { queries: { members: false } } });
			await client.members.search('guild', query);
			expect(request).not.toHaveBeenCalled();
			for (const options of [
				true,
				{ force: true },
				{ force: true, cacheQuery: true },
				{ cacheQuery: false },
			] as const) {
				request.mockClear();
				await client.members.search('guild', query, options);
				expect(request).toHaveBeenCalledOnce();
			}
		} finally {
			vi.restoreAllMocks();
		}
	});

	test.each([
		{ query: '' },
		{ query: 'missing' },
		{ query: 'alpha', limit: 0 },
		{ query: 'alpha', limit: 1001 },
		{ query: 'alpha', limit: 1.5 },
		{ query: 'alpha', extra: true },
	])('search falls back without changing the query: %j', async query => {
		const { client } = await setup();
		await client.cache.members!.set(
			CacheFrom.Test,
			'8',
			'guild',
			apiMember({ user: apiUser({ id: '8', username: 'Alpha' }) }),
		);
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		try {
			await client.members.search('guild', query);
			expect(request).toHaveBeenCalledOnce();
			expect(request).toHaveBeenLastCalledWith(
				'GET',
				'/guilds/guild/members/search',
				expect.objectContaining({ query }),
			);
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('search uses REST for empty scopes, disabled users and unresolved selected members', async () => {
		const { client } = await setup();
		const query = { query: 'alpha' };
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		try {
			await client.members.search('empty', query);
			expect(request).toHaveBeenCalledOnce();
			await client.cache.members!.set(
				CacheFrom.Test,
				'8',
				'guild',
				apiMember({ user: apiUser({ id: '8', username: 'Alpha' }) }),
			);
			const bulk = vi.spyOn(client.cache.members!, 'bulk').mockResolvedValue([]);
			request.mockClear();
			await client.members.search('guild', query);
			expect(bulk).toHaveBeenCalledWith(['8'], 'guild');
			expect(request).toHaveBeenCalledOnce();
			bulk.mockRestore();
			client.setServices({ cache: { disabledCache: { users: true } } });
			request.mockClear();
			await client.members.search('guild', query);
			expect(request).toHaveBeenCalledOnce();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('guild counts bypass a cached guild and preserve the REST patch path', async () => {
		const { client } = await setup();
		const payload = { id: '8', name: 'rest-name', approximate_member_count: 42 };
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue(payload);
		try {
			await client.guilds.fetch('8');
			await client.guilds.fetch('8', { query: { with_counts: false } });
			expect(request).not.toHaveBeenCalled();
			const guild = await client.guilds.fetch('8', { query: { with_counts: true } });
			expect(request).toHaveBeenCalledOnce();
			expect(request).toHaveBeenLastCalledWith(
				'GET',
				'/guilds/8',
				expect.objectContaining({ query: { with_counts: true } }),
			);
			expect(guild.name).toBe('rest-name');
			expect(await client.cache.guilds!.raw('8')).toMatchObject(payload);
			request.mockClear();
			await client.guilds.raw('8', { query: { with_counts: true } });
			expect(request).toHaveBeenCalledOnce();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('active threads exclude archived entries and sort descending, distinguishing an empty scope', async () => {
		const client = new Client();
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue({ threads: [], members: [] });
		try {
			await client.threads.listGuildActive('guild');
			expect(request).toHaveBeenCalledOnce();
			request.mockClear();
			await client.cache.channels!.set(CacheFrom.Test, '1', 'guild', {
				id: '1',
				type: ChannelType.GuildText,
				position: 0,
				name: 'text',
			});
			expect(await client.threads.listGuildActive('guild')).toEqual([]);
			expect(request).not.toHaveBeenCalled();
			for (const [id, archived] of [
				['9', false],
				['100', true],
				['30', false],
				['10', false],
			] as const) {
				await client.cache.channels!.set(CacheFrom.Test, id, 'guild', {
					id,
					type: ChannelType.PublicThread,
					position: 0,
					applied_tags: [],
					name: id,
					parent_id: '1',
					thread_metadata: {
						archived,
						auto_archive_duration: 60,
						archive_timestamp: '2026-01-01T00:00:00Z',
						locked: false,
					},
				});
			}
			await client.cache.channels!.set(CacheFrom.Test, '20', 'guild', {
				id: '20',
				type: ChannelType.PrivateThread,
				position: 0,
				applied_tags: [],
				name: 'partial',
				parent_id: '1',
			});
			expect((await client.threads.listGuildActive('guild')).map(x => x.id)).toEqual(['30', '20', '10', '9']);
			expect(request).not.toHaveBeenCalled();
			await client.threads.listGuildActive('guild', true);
			expect(request).toHaveBeenCalledOnce();
		} finally {
			vi.restoreAllMocks();
		}
	});

	test('no defined query keeps all cached entries, force bypasses them and empty scopes use REST', async () => {
		const { client } = await setup();
		client.setServices({ cache: { queries: false } });
		const request = vi.spyOn(client.rest, 'request').mockResolvedValue([]);
		try {
			expect(await client.members.list('guild')).toHaveLength(ids.length);
			expect(await client.bans.list('guild', { limit: undefined })).toHaveLength(ids.length);
			expect(await client.guilds.list({ with_counts: undefined })).toHaveLength(ids.length);
			expect(request).not.toHaveBeenCalled();
			for (const options of [true, { force: true, cacheQuery: true }] as const) {
				await client.members.list('guild', { limit: 1 }, options);
				await client.bans.list('guild', undefined, options);
				await client.guilds.list(undefined, options);
			}
			expect(request).toHaveBeenCalledTimes(6);
			client.setServices({ cache: { queries: true } });
			await client.members.list('empty', { limit: 1 });
			await client.bans.list('empty', { limit: 1 });
			await client.cache.guilds!.flush();
			await client.guilds.list({ limit: 1 });
			expect(request).toHaveBeenCalledTimes(9);
		} finally {
			vi.restoreAllMocks();
		}
	});
});

describe('event dispatch with a failing cache adapter', () => {
	test('a message update with messages disabled does not depend on reading the author', async () => {
		const client = new Client();
		const adapter = new MemoryAdapter();
		adapter.get = () => {
			throw new Error('read unavailable');
		};
		client.setServices({ cache: { adapter, disabledCache: { messages: true } } });
		const seen = vi.fn();
		client.events.onFail = vi.fn();
		client.events.set([createEvent({ data: { name: 'messageUpdate' }, run: seen }) as never]);
		const message = apiMessage({ content: 'edited' });

		await client.events.runEvent('MESSAGE_UPDATE', client, message, 0);

		expect(client.events.onFail).not.toHaveBeenCalled();
		expect(seen).toHaveBeenCalledWith([expect.objectContaining({ content: 'edited' }), undefined], client, 0);
	});

	test('runs listeners for hydrating events and reports the cache error', async () => {
		const failure = new Error('adapter down');
		const adapter = new MemoryAdapter();
		adapter.bulkPatch = () => {
			throw failure;
		};
		const client = new Client();
		client.setServices({ cache: { adapter, disabledCache: { messages: true } } });
		const ran: string[] = [];
		client.events.set([
			createEvent({ data: { name: 'messageCreate' }, run: () => void ran.push('message') }) as never,
			createEvent({ data: { name: 'typingStart' }, run: () => void ran.push('typing') }) as never,
		]);
		const onFail = vi.fn();
		client.events.onFail = onFail;
		const member = apiMember();

		await client.events.runEvent('MESSAGE_CREATE', client, apiMessage(), 0);
		await client.events.runEvent(
			'TYPING_START',
			client,
			{ channel_id: 'channel-1', guild_id: 'guild-1', user_id: member.user.id, timestamp: 0, member },
			0,
		);

		expect(ran).toEqual(['message', 'typing']);
		expect(onFail.mock.calls).toEqual([
			['MESSAGE_CREATE', failure],
			['TYPING_START', failure],
		]);
	});
});

const orderingAdapterKinds = ['MemoryAdapter', 'async MemoryAdapter'] as const;

// Every call yields to the event loop like a networked adapter, yet still applies in invocation order.
function createOrderingAdapter(kind: (typeof orderingAdapterKinds)[number]): Adapter {
	const memory = new MemoryAdapter();
	if (kind === 'MemoryAdapter') return memory;
	return new Proxy(memory, {
		get(target, key) {
			if (key === 'isAsync') return true;
			const value = Reflect.get(target, key);
			if (typeof value !== 'function') return value;
			return async (...args: unknown[]) => {
				await new Promise(resolve => setTimeout(resolve, 0));
				return value.apply(target, args);
			};
		},
	});
}

/** The inter-call ordering every adapter must honor, because gateway dispatch issues cache calls without awaiting. */
async function expectAdapterAppliesCallsInOrder(adapter: Adapter) {
	const relationship = ['channel.guild-1', 'channel-1'] as const;
	await adapter.set('channel.channel-1', { id: 'channel-1', name: 'seed' }, relationship);

	const oldRead = adapter.get('channel.channel-1');
	const patched = adapter.patch('channel.channel-1', { name: 'patched', topic: 'patched' }, relationship);
	const replaced = adapter.set('channel.channel-1', { id: 'channel-1', name: 'replaced' }, relationship);
	expect(await oldRead).toEqual({ id: 'channel-1', name: 'seed' });
	await Promise.all([patched, replaced]);
	expect(await adapter.get('channel.channel-1')).toEqual({ id: 'channel-1', name: 'replaced' });

	// More entries than one chunk of a batching adapter, so the contested key lands in a later chunk.
	const ids = Array.from({ length: 150 }, (_, index) => `role-${index}`);
	await adapter.bulkSet(ids.map(id => [`role.${id}`, { id, name: 'seed' }, ['role.guild-1', id]] as const));
	const removed = adapter.bulkRemove(ids.map(id => `role.${id}`));
	const restored = adapter.set('role.role-149', { id: 'role-149', name: 'restored' }, ['role.guild-1', 'role-149']);
	await Promise.all([removed, restored]);
	expect(await adapter.get('role.role-149')).toEqual({ id: 'role-149', name: 'restored' });
	expect(await adapter.get('role.role-0')).toBeFalsy();
	expect(await adapter.keys('role.guild-1')).toEqual(['role.role-149']);
}

describe('adapter call ordering contract', () => {
	test.each(orderingAdapterKinds)('%s applies separate calls in invocation order', async kind => {
		await expectAdapterAppliesCallsInOrder(createOrderingAdapter(kind));
	});
});

describe('event dispatch cache write order', () => {
	function createOrderingClient(kind: (typeof orderingAdapterKinds)[number], trackMemberCount = false) {
		const client = new Client();
		client.setServices({ cache: { adapter: createOrderingAdapter(kind), trackMemberCount } });
		return client;
	}

	function textChannel(name: string) {
		return { id: 'channel-1', type: ChannelType.GuildText, guild_id: 'guild-1', name, position: 0 };
	}

	function role(name: string) {
		return {
			id: 'role-1',
			name,
			color: 0,
			hoist: false,
			position: 1,
			permissions: '0',
			managed: false,
			mentionable: false,
		};
	}

	test.each(
		orderingAdapterKinds.flatMap(kind =>
			[false, true].flatMap(trackMemberCount =>
				[true, false].map(listener => [kind, trackMemberCount, listener] as const),
			),
		),
	)(
		'a guild snapshot does not overwrite a later channel update (%s, trackMemberCount: %s, guildCreate listener: %s)',
		async (kind, trackMemberCount, listener) => {
			const client = createOrderingClient(kind, trackMemberCount);
			if (listener) client.events.set([createEvent({ data: { name: 'guildCreate' }, run() {} }) as never]);
			const guild = {
				id: 'guild-1',
				name: 'guild',
				joined_at: new Date().toISOString(),
				channels: [textChannel('from snapshot')],
			};

			// Both packets arrive in one socket read, so they dispatch in the same tick.
			await Promise.all([
				client.events.execute({ t: 'GUILD_CREATE', d: guild } as never, client as never, 0),
				client.events.execute({ t: 'CHANNEL_UPDATE', d: textChannel('updated') } as never, client as never, 0),
			]);

			expect((await client.cache.channels?.raw('channel-1'))?.name).toBe('updated');
		},
	);

	test.each(orderingAdapterKinds)(
		'a channelUpdate listener does not let its update recreate a channel deleted right after (%s)',
		async kind => {
			const client = createOrderingClient(kind);
			await client.cache.channels!.set(CacheFrom.Test, 'channel-1', 'guild-1', textChannel('old') as never);
			client.events.set([createEvent({ data: { name: 'channelUpdate' }, run() {} }) as never]);

			const updating = client.events.execute(
				{ t: 'CHANNEL_UPDATE', d: textChannel('updated') } as never,
				client as never,
				0,
			);
			await new Promise(resolve => setImmediate(resolve));
			await client.events.execute({ t: 'CHANNEL_DELETE', d: textChannel('updated') } as never, client as never, 0);
			await updating;

			expect(await client.cache.channels?.raw('channel-1')).toBeFalsy();
		},
	);

	test.each(orderingAdapterKinds)(
		'update hooks still receive the cached value from before the packet (%s)',
		async kind => {
			const client = createOrderingClient(kind);
			const cache = client.cache;
			const oldUser = apiUser({ username: 'old user' });
			const newUser = { ...oldUser, username: 'new user' };
			const oldMember = apiMember({ user: oldUser, nick: 'old nick' });
			const oldAuthor = apiUser({ username: 'old author' });
			const oldMessage = apiMessage({ guildId: 'guild-1', author: oldAuthor, content: 'old content' });
			await cache.channels!.set(CacheFrom.Test, 'channel-1', 'guild-1', textChannel('old') as never);
			await cache.roles!.set(CacheFrom.Test, 'role-1', 'guild-1', role('old role') as never);
			await cache.members!.set(CacheFrom.Test, oldUser.id, 'guild-1', oldMember);
			await cache.messages!.set(CacheFrom.Test, oldMessage.id, oldMessage.channel_id, oldMessage);

			const seen: Record<string, unknown> = {};
			client.events.set([
				createEvent({
					data: { name: 'channelUpdate' },
					run: ([, old]) => void (seen.channel = old && 'name' in old ? old.name : old),
				}),
				createEvent({ data: { name: 'guildRoleUpdate' }, run: ([, old]) => void (seen.role = old?.name) }),
				createEvent({
					data: { name: 'guildMemberUpdate' },
					run: ([, old]) => void (seen.member = [old?.nick, old?.user.username]),
				}),
				createEvent({
					data: { name: 'messageUpdate' },
					run: ([, old]) => void (seen.message = [old?.content, old?.author.username]),
				}),
			] as never);

			await Promise.all([
				client.events.execute({ t: 'CHANNEL_UPDATE', d: textChannel('new') } as never, client as never, 0),
				client.events.execute(
					{ t: 'GUILD_ROLE_UPDATE', d: { guild_id: 'guild-1', role: role('new role') } } as never,
					client as never,
					0,
				),
				client.events.execute(
					{
						t: 'GUILD_MEMBER_UPDATE',
						d: { ...oldMember, user: newUser, nick: 'new nick', guild_id: 'guild-1' },
					} as never,
					client as never,
					0,
				),
				client.events.execute(
					{
						t: 'MESSAGE_UPDATE',
						d: { ...oldMessage, author: { ...oldAuthor, username: 'new author' }, content: 'new content' },
					} as never,
					client as never,
					0,
				),
			]);

			expect(seen).toEqual({
				channel: 'old',
				role: 'old role',
				member: ['old nick', 'old user'],
				message: ['old content', 'old author'],
			});
			expect((await cache.channels?.raw('channel-1'))?.name).toBe('new');
			expect((await cache.roles?.raw('role-1'))?.name).toBe('new role');
			expect((await cache.members?.raw(oldUser.id, 'guild-1'))?.nick).toBe('new nick');
			expect((await cache.users?.raw(oldUser.id))?.username).toBe('new user');
			expect((await cache.messages?.raw(oldMessage.id))?.content).toBe('new content');
			expect((await cache.users?.raw(oldAuthor.id))?.username).toBe('new author');
		},
	);

	test.each(orderingAdapterKinds)(
		'a partial message update sees its original author before a later packet changes the user (%s)',
		async kind => {
			const client = createOrderingClient(kind);
			const author = apiUser({ username: 'before' });
			const message = apiMessage({ author, content: 'original' });
			await client.cache.messages!.set(CacheFrom.Test, message.id, message.channel_id, message);
			const seen = vi.fn();
			client.events.set([createEvent({ data: { name: 'messageUpdate' }, run: seen }) as never]);
			const partial = { id: message.id, channel_id: message.channel_id, content: 'edited' };
			const later = apiMessage({ author: { ...author, username: 'after' } });

			await Promise.all([
				client.events.execute({ t: 'MESSAGE_UPDATE', d: partial } as never, client as never, 0),
				client.events.execute({ t: 'MESSAGE_CREATE', d: later } as never, client as never, 0),
			]);

			expect(seen.mock.calls[0]?.[0][1]).toMatchObject({ content: 'original', author: { username: 'before' } });
			expect((await client.cache.users!.raw(author.id))?.username).toBe('after');
			expect((await client.cache.messages!.raw(message.id))?.content).toBe('edited');
		},
	);

	test('reports a write that fails while its hook still reads, after the hook failure and without silencing listeners', async () => {
		const failure = new Error('adapter down');
		const memory = new MemoryAdapter();
		await memory.set('channel.channel-1', textChannel('old'), ['channel.guild-1', 'channel-1']);
		const adapter = new Proxy(memory, {
			get(target, key) {
				if (key === 'isAsync') return true;
				// The write rejects at once, while the hook's read is still waiting on the event loop.
				if (key === 'bulkSet') return () => Promise.reject(failure);
				const value = Reflect.get(target, key);
				if (typeof value !== 'function') return value;
				return async (...args: unknown[]) => {
					await new Promise(resolve => setTimeout(resolve, 5));
					return value.apply(target, args);
				};
			},
		});
		const client = new Client();
		client.setServices({ cache: { adapter } });
		const seen: unknown[] = [];
		client.events.set([
			createEvent({
				data: { name: 'channelUpdate' },
				run: ([, old]) => void seen.push(old && 'name' in old ? old.name : old),
			}),
			createEvent({ data: { name: 'guildRoleUpdate' }, run: () => void seen.push('role') }),
		] as never);
		const onFail = vi.fn();
		client.events.onFail = onFail;

		await client.events.execute({ t: 'CHANNEL_UPDATE', d: textChannel('new') } as never, client as never, 0);
		// A role without permissions makes the hook throw, so its listener is skipped while the write still runs.
		await client.events.execute(
			{ t: 'GUILD_ROLE_UPDATE', d: { guild_id: 'guild-1', role: { id: 'role-1', name: 'broken' } } } as never,
			client as never,
			0,
		);

		expect(seen).toEqual(['old']);
		expect(onFail.mock.calls).toEqual([
			['CHANNEL_UPDATE', failure],
			['GUILD_ROLE_UPDATE', expect.any(TypeError)],
			['GUILD_ROLE_UPDATE', failure],
		]);
	});

	test.each(orderingAdapterKinds)(
		'a voice state update carrying a member does not overwrite a later voice state removal (%s)',
		async kind => {
			const client = createOrderingClient(kind);
			const member = apiMember();
			const voiceState = (channelId: string | null) => ({
				guild_id: 'guild-1',
				channel_id: channelId,
				user_id: member.user.id,
				session_id: 'session-1',
				deaf: false,
				mute: false,
				self_deaf: false,
				self_mute: false,
				self_video: false,
				suppress: false,
				request_to_speak_timestamp: null,
			});

			await Promise.all([
				client.cache.onPacket({ t: 'VOICE_STATE_UPDATE', d: { ...voiceState('voice-1'), member } } as never),
				client.cache.onPacket({ t: 'VOICE_STATE_UPDATE', d: voiceState(null) } as never),
			]);

			expect(await client.cache.voiceStates?.raw(member.user.id, 'guild-1')).toBeFalsy();
			expect(await client.cache.members?.raw(member.user.id, 'guild-1')).toBeDefined();
		},
	);

	test.each(orderingAdapterKinds.flatMap(kind => [true, false].map(listener => [kind, listener] as const)))(
		'a collector still receives the value cached before its packet (%s, channelUpdate listener: %s)',
		async (kind, listener) => {
			const client = createOrderingClient(kind);
			await client.cache.channels!.set(CacheFrom.Test, 'channel-1', 'guild-1', textChannel('old') as never);
			if (listener) client.events.set([createEvent({ data: { name: 'channelUpdate' }, run() {} }) as never]);
			const seen: unknown[] = [];
			client.collectors.create({
				event: 'channelUpdate',
				filter: ([, old]: [unknown, { name?: string } | undefined]) => {
					seen.push(old?.name);
					return true;
				},
				run() {},
			} as never);

			await client.events.execute({ t: 'CHANNEL_UPDATE', d: textChannel('new') } as never, client as never, 0);

			expect(seen).toEqual(['old']);
		},
	);

	test.each(orderingAdapterKinds)(
		'a channel update does not overwrite the overwrites of a later guild snapshot (%s)',
		async kind => {
			const client = createOrderingClient(kind);
			const overwrite = (id: string) => ({ id, type: 0, allow: '0', deny: '0' });
			const withOverwrite = (id: string) => ({ ...textChannel('channel'), permission_overwrites: [overwrite(id)] });

			await Promise.all([
				client.cache.onPacket({ t: 'CHANNEL_UPDATE', d: withOverwrite('stale-role') } as never),
				client.cache.onPacket({
					t: 'GUILD_CREATE',
					d: { id: 'guild-1', name: 'guild', channels: [withOverwrite('current-role')] },
				} as never),
			]);

			expect((await client.cache.overwrites?.raw('channel-1'))?.map(entry => entry.id)).toEqual(['current-role']);
		},
	);

	test.each(
		[false, true].flatMap(trackMemberCount => orderingAdapterKinds.map(kind => [kind, trackMemberCount] as const)),
	)('a member removal does not remove a later presence (%s, trackMemberCount: %s)', async (kind, trackMemberCount) => {
		const client = createOrderingClient(kind, trackMemberCount);
		const member = apiMember();
		const presence = { ...presenceData('guild-1', PresenceUpdateStatus.Online), user: { id: member.user.id } };
		await client.cache.presences!.set(CacheFrom.Test, member.user.id, 'guild-1', presence as never);

		await Promise.all([
			client.cache.onPacket({ t: 'GUILD_MEMBER_REMOVE', d: { guild_id: 'guild-1', user: member.user } } as never),
			client.cache.onPacket({ t: 'PRESENCE_UPDATE', d: presence } as never),
		]);

		expect(await client.cache.presences?.contains(member.user.id, 'guild-1')).toBe(true);
	});

	test('still reports a failed write when reporting the hook failure throws', async () => {
		const failure = new Error('adapter down');
		const adapter = new Proxy(new MemoryAdapter(), {
			get(target, key) {
				if (key === 'isAsync') return true;
				if (key === 'bulkSet') return () => Promise.reject(failure);
				const value = Reflect.get(target, key);
				if (typeof value !== 'function') return value;
				return async (...args: unknown[]) => {
					await new Promise(resolve => setTimeout(resolve, 5));
					return value.apply(target, args);
				};
			},
		});
		const client = new Client();
		client.setServices({ cache: { adapter } });
		client.events.set([createEvent({ data: { name: 'guildRoleUpdate' }, run() {} })] as never);
		const onFail = vi.fn((_event: unknown, error: unknown) => {
			if (error instanceof TypeError) throw error;
		});
		client.events.onFail = onFail;

		// A role without permissions makes the hook throw.
		await expect(
			client.events.execute(
				{ t: 'GUILD_ROLE_UPDATE', d: { guild_id: 'guild-1', role: { id: 'role-1', name: 'broken' } } } as never,
				client as never,
				0,
			),
		).rejects.toBeInstanceOf(TypeError);

		expect(onFail.mock.calls[0]).toEqual(['GUILD_ROLE_UPDATE', expect.any(TypeError)]);
		expect(onFail.mock.calls).toContainEqual(['GUILD_ROLE_UPDATE', failure]);
	});
});

describe('MemoryAdapter flat buckets and hybrid relationships', () => {
	test.each(['ban', 'user'])('ban writes respect custom %s keys on MemoryAdapter', async resource => {
		const { cache } = new Client();
		const bans = cache.bans!;
		const users = cache.users!;
		if (resource === 'ban') bans.hashGuildId = (guild, id) => `ban.${guild}.custom-${id}`;
		else users.hashId = id => `user.custom-${id}`;
		const user = apiUser();
		await bans.set(CacheFrom.Rest, user.id, 'guild', { user, reason: 'spam' });

		expect(await bans.get(user.id, 'guild')).toMatchObject({ reason: 'spam', user: { id: user.id } });
		expect(await bans.values('guild')).toHaveLength(1);
		await bans.remove(user.id, 'guild');
		expect(await bans.count('guild')).toBe(0);
	});

	test('promotes relationships from array to Set at 128 entries and handles removals across the threshold', () => {
		const adapter = new MemoryAdapter();
		const guildId = 'guild-large';

		for (let i = 0; i < 128; i++) {
			adapter.set(`member.${guildId}.user-${i}`, { id: `user-${i}`, guild_id: guildId }, [
				`member.${guildId}`,
				`user-${i}`,
			]);
		}

		expect(Array.isArray(adapter.relationships.get('member')?.get(guildId))).toBe(true);
		expect(adapter.count(`member.${guildId}`)).toBe(128);
		expect(adapter.contains(`member.${guildId}`, 'user-0')).toBe(true);
		expect(adapter.contains(`member.${guildId}`, 'user-127')).toBe(true);

		// Swap-remove in array mode
		adapter.remove(`member.${guildId}.user-10`);
		expect(adapter.count(`member.${guildId}`)).toBe(127);
		expect(adapter.contains(`member.${guildId}`, 'user-10')).toBe(false);
		expect(adapter.get(`member.${guildId}.user-10`)).toBeNull();
		expect(adapter.contains(`member.${guildId}`, 'user-127')).toBe(true);

		// Re-add and cross promotion threshold (> 128)
		adapter.set(`member.${guildId}.user-10`, { id: 'user-10', guild_id: guildId }, [`member.${guildId}`, 'user-10']);
		adapter.set(`member.${guildId}.user-128`, { id: 'user-128', guild_id: guildId }, [`member.${guildId}`, 'user-128']);
		expect(adapter.relationships.get('member')?.get(guildId)).toBeInstanceOf(Set);
		expect(adapter.count(`member.${guildId}`)).toBe(129);
		expect(adapter.getToRelationship(`member.${guildId}`).length).toBe(129);
		expect(adapter.keys(`member.${guildId}`).length).toBe(129);
		expect(adapter.values(`member.${guildId}`).length).toBe(129);

		// Overwrite existing entry does not duplicate
		adapter.patch(`member.${guildId}.user-128`, { nick: 'updated' }, [`member.${guildId}`, 'user-128']);
		expect(adapter.count(`member.${guildId}`)).toBe(129);
		expect(adapter.get(`member.${guildId}.user-128`)).toEqual({
			id: 'user-128',
			guild_id: guildId,
			nick: 'updated',
		});

		// Remove via removeToRelationship and removeRelationship
		adapter.removeToRelationship(`member.${guildId}`, ['user-0', 'user-128', 'missing']);
		expect(adapter.count(`member.${guildId}`)).toBe(127);
		expect(adapter.get(`member.${guildId}.user-0`)).toBeNull();
		expect(adapter.get(`member.${guildId}.user-128`)).toBeNull();

		adapter.removeRelationship(`member.${guildId}`);
		expect(adapter.count(`member.${guildId}`)).toBe(0);
		expect(adapter.buckets.size).toBe(0);
		expect(adapter.relationships.size).toBe(0);
	});

	test('supports opaque encode/decode codecs across all layouts, empty overwrites, and distinct relationship IDs', () => {
		let blockDecode = false;
		const adapter = new MemoryAdapter<string>({
			encode: data => JSON.stringify(data),
			decode: data => {
				if (blockDecode) throw new Error('decode should not run');
				return JSON.parse(data);
			},
		});

		// root
		adapter.set('guild.g1', { id: 'g1', member_count: 10 }, ['guild', 'g1']);
		// guild-indexed (channel + overwrites including empty array)
		adapter.set('channel.c1', { id: 'c1', guild_id: 'g1', name: 'general' }, ['channel.g1', 'c1']);
		adapter.set('overwrite.c1', [{ id: 'r1', guild_id: 'g1', allow: '8', deny: '0', type: 0 }], ['overwrite.g1', 'c1']);
		adapter.set('overwrite.c2', [], ['overwrite.g1', 'c2']);
		// guild-keyed
		adapter.set('member.g1.u1', { id: 'u1', guild_id: 'g1' }, ['member.g1', 'u1']);
		// message with distinct physical vs relationship ID
		adapter.set('message.phys-1', { id: 'phys-1', channel_id: 'c1', content: 'hi' }, ['message.c1', 'rel-1']);
		// custom
		adapter.set('custom.e1', { id: 'e1', value: 1 }, ['custom.g1', 'e1']);

		expect(adapter.get('guild.g1')).toEqual({ id: 'g1', member_count: 10 });
		expect(adapter.increment('guild.g1', 'member_count', 5)).toBe(15);
		expect(adapter.get('guild.g1')).toEqual({ id: 'g1', member_count: 15 });
		expect(adapter.get('overwrite.c2')).toEqual([]);
		expect(adapter.keys('overwrite.g1').sort()).toEqual(['overwrite.c1', 'overwrite.c2']);
		expect(adapter.keys('message.c1')).toEqual(['message.phys-1']);
		expect(adapter.getToRelationship('message.c1')).toEqual(['rel-1']);
		expect(adapter.scan('member.g1.*')).toEqual([{ id: 'u1', guild_id: 'g1' }]);
		expect(adapter.scan('channel.*', true)).toEqual(['channel.c1']);

		// Transition non-empty overwrites -> empty array -> remove without decode
		adapter.set('overwrite.c1', [], ['overwrite.g1', 'c1']);
		expect(adapter.get('overwrite.c1')).toEqual([]);

		// Removals must never invoke decode
		blockDecode = true;
		adapter.remove('channel.c1');
		adapter.removeToRelationship('overwrite.g1', 'c1');
		adapter.removeRelationship('overwrite.g1');
		adapter.remove('member.g1.u1');
		adapter.removeToRelationship('message.c1', 'rel-1');
		adapter.remove('custom.e1');
		adapter.remove('guild.g1');
		blockDecode = false;

		expect(adapter.count('guild')).toBe(0);
		expect(adapter.count('channel.g1')).toBe(0);
		expect(adapter.count('overwrite.g1')).toBe(0);
		expect(adapter.count('member.g1')).toBe(0);
		expect(adapter.count('message.c1')).toBe(0);
		expect(adapter.count('custom.g1')).toBe(0);
		expect(adapter.buckets.size).toBe(0);
		expect(adapter.relationships.size).toBe(0);
	});

	test('external async Adapter implementing only the standard Adapter interface works end-to-end', async () => {
		const backing = new MemoryAdapter();
		const observedCalls: string[] = [];
		const observedBulkPatchEntries: Parameters<Adapter['bulkPatch']>[0][] = [];

		const externalAdapter: Adapter = {
			isAsync: true,
			async start() {},
			async scan(query: string, keys?: boolean) {
				observedCalls.push('scan');
				return keys ? backing.scan(query, true) : backing.scan(query, false);
			},
			async bulkGet(keys) {
				observedCalls.push('bulkGet');
				return backing.bulkGet(keys);
			},
			async get(key) {
				observedCalls.push('get');
				return backing.get(key);
			},
			async bulkSet(entries) {
				observedCalls.push('bulkSet');
				backing.bulkSet(entries);
			},
			async set(key, value, relationship) {
				observedCalls.push('set');
				backing.set(key, value, relationship);
			},
			async bulkPatch(entries) {
				observedCalls.push('bulkPatch');
				observedBulkPatchEntries.push(entries);
				backing.bulkPatch(entries);
			},
			async patch(key, value, relationship) {
				observedCalls.push('patch');
				backing.patch(key, value, relationship);
			},
			async values(to) {
				return backing.values(to);
			},
			async keys(to) {
				return backing.keys(to);
			},
			async count(to) {
				return backing.count(to);
			},
			async bulkRemove(keys) {
				backing.bulkRemove(keys);
			},
			async remove(key) {
				backing.remove(key);
			},
			async flush() {
				backing.flush();
			},
			async contains(to, key) {
				return backing.contains(to, key);
			},
			async getToRelationship(to) {
				return backing.getToRelationship(to);
			},
			async removeToRelationship(to, keys) {
				backing.removeToRelationship(to, keys);
			},
			async removeRelationship(to) {
				backing.removeRelationship(to);
			},
		};

		const client = new Client({
			getRC: () => ({
				locations: { base: '', output: '' },
				intents,
				token: '',
			}),
		});
		client.setServices({ cache: { adapter: externalAdapter } });

		// Standard conformance suite
		await client.cache.testAdapter();

		// Full GUILD_CREATE via guilds.patch must route through adapter.bulkPatch with hoisted relationship strings
		await client.cache.guilds!.patch(CacheFrom.Gateway, 'g-ext', {
			id: 'g-ext',
			name: 'External Guild',
			unavailable: false,
			roles: [
				{ id: 'r1', name: 'Role 1' },
				{ id: 'r2', name: 'Role 2' },
			],
			channels: [
				{
					id: 'c1',
					type: ChannelType.GuildText,
					name: 'general',
					permission_overwrites: [{ id: 'r1', allow: '8', deny: '0', type: 0 }],
				},
				{
					id: 'c2',
					type: ChannelType.GuildText,
					name: 'random',
					permission_overwrites: [{ id: 'r2', allow: '4', deny: '0', type: 0 }],
				},
			],
			members: [
				{
					user: { id: 'u1', username: 'alice', discriminator: '0', avatar: null },
					roles: ['r1'],
					joined_at: '2024-01-01T00:00:00.000Z',
					deaf: false,
					mute: false,
					flags: 0,
				},
			],
		} as any);

		expect(observedCalls).toContain('bulkPatch');
		expect(observedBulkPatchEntries.length).toBe(1);
		expect(await client.cache.guilds!.raw('g-ext')).toMatchObject({ id: 'g-ext', name: 'External Guild' });
		expect(await client.cache.roles!.count('g-ext')).toBe(2);
		expect(await client.cache.channels!.count('g-ext')).toBe(2);
		expect(await client.cache.overwrites!.count('g-ext')).toBe(2);
		expect(await client.cache.members!.count('g-ext')).toBe(1);
		expect(await client.cache.users!.count()).toBe(1);
		expect(await client.cache.channels!.raw('c1')).not.toHaveProperty('permission_overwrites');

		await client.cache.messages!.set(CacheFrom.Gateway, 'm1', 'c1', {
			id: 'm1',
			channel_id: 'c1',
			content: 'hello',
			author: { id: 'u2', username: 'bob', discriminator: '0', avatar: null },
		});
		expect(await client.cache.messages!.count('c1')).toBe(1);
		expect(await client.cache.users!.raw('u2')).toMatchObject({ id: 'u2', username: 'bob' });

		await client.cache.guilds!.remove('g-ext');
		expect(await client.cache.guilds!.raw('g-ext')).toBeUndefined();
		expect(await client.cache.channels!.count('g-ext')).toBe(0);
		expect(await client.cache.roles!.count('g-ext')).toBe(0);
		expect(await client.cache.overwrites!.count('g-ext')).toBe(0);
		expect(await client.cache.members!.count('g-ext')).toBe(0);
		expect(await client.cache.messages!.count('c1')).toBe(0);
	});

	test('preserves standard root entries when mixed with non-standard root relationships', () => {
		const adapter = new MemoryAdapter();
		adapter.set('user.u1', { id: 'u1' }, ['user', 'u1']);
		adapter.set('user.u2', { id: 'u2' }, ['user', 'alias-2']);
		adapter.set('user.u3', { id: 'u3' }, ['user', 'u3']);

		expect(adapter.count('user')).toBe(3);
		expect(adapter.contains('user', 'u1')).toBe(true);
		expect(adapter.contains('user', 'alias-2')).toBe(true);
		expect(adapter.contains('user', 'u3')).toBe(true);
		expect(adapter.keys('user').sort()).toEqual(['user.u1', 'user.u2', 'user.u3']);
		expect(adapter.getToRelationship('user').sort()).toEqual(['alias-2', 'u1', 'u3']);

		adapter.remove('user.u1');
		expect(adapter.count('user')).toBe(2);
		expect(adapter.contains('user', 'u1')).toBe(false);

		adapter.removeToRelationship('user', 'u3');
		expect(adapter.count('user')).toBe(1);
		expect(adapter.keys('user')).toEqual(['user.u2']);

		adapter.removeRelationship('user');
		expect(adapter.count('user')).toBe(0);
		expect(adapter.buckets.size).toBe(0);
		expect(adapter.relationships.size).toBe(0);
	});

	test('scan binds this when invoking stateful codec decode', () => {
		class StatefulCodec {
			prefix = 'decoded:';
			encode(data: { id: string; name: string }) {
				return `${data.id}|${data.name}`;
			}
			decode(raw: string) {
				const [id, name] = raw.split('|');
				return { id, name: `${this.prefix}${name}` };
			}
		}
		const adapter = new MemoryAdapter(new StatefulCodec());
		adapter.set('channel.c1', { id: 'c1', name: 'general' }, ['channel.g1', 'c1']);
		expect(adapter.scan('channel.*')).toEqual([{ id: 'c1', name: 'decoded:general' }]);
	});

	test('guilds direct write handles prefixed guild IDs and honors prototype spies', async () => {
		const adapter = new MemoryAdapter();
		const client: any = {};
		const cache = new Cache(0, adapter, {}, client);
		client.cache = cache;

		await cache.guilds!.set(CacheFrom.Test, 'guild.g-pref', { id: 'g-pref', name: 'Prefixed' } as any);
		expect(await cache.guilds!.raw('g-pref')).toEqual({ id: 'g-pref', name: 'Prefixed' });
		expect(await cache.guilds!.raw('guild.g-pref')).toEqual({ id: 'g-pref', name: 'Prefixed' });

		const spy = vi.spyOn(MemoryAdapter.prototype, 'bulkPatch');
		try {
			await cache.guilds!.patch(CacheFrom.Test, 'g-pref', { id: 'g-pref', name: 'Patched' } as any);
			expect(spy).toHaveBeenCalledTimes(1);
			expect(await cache.guilds!.raw('g-pref')).toEqual({ id: 'g-pref', name: 'Patched' });
		} finally {
			spy.mockRestore();
		}
	});

	test('sync MemoryAdapter returns non-Promise reads while async adapters preserve Promises and values()/bulk() match get()', async () => {
		const guildId = '100000000000000001';
		const channelId = '100000000000000002';
		const roleId = '100000000000000003';
		const userId = '100000000000000004';
		const emojiId = '100000000000000005';
		const stickerId = '100000000000000006';
		const messageId = '100000000000000007';
		const stageId = '100000000000000008';

		const user = apiUser({ id: userId, username: 'alice' });
		const seed = async (cache: Cache) => {
			await cache.guilds!.set(CacheFrom.Test, guildId, { id: guildId, name: 'Test Guild' } as any);
			await cache.channels!.set(CacheFrom.Test, channelId, guildId, {
				id: channelId,
				guild_id: guildId,
				type: ChannelType.GuildText,
				name: 'general',
			} as any);
			await cache.roles!.set(CacheFrom.Test, roleId, guildId, {
				id: roleId,
				name: 'mod',
				permissions: '8',
				position: 1,
			} as any);
			await cache.overwrites!.set(CacheFrom.Test, channelId, guildId, [
				{ id: roleId, type: 0, allow: '1024', deny: '0' },
			] as any);
			await cache.members!.set(CacheFrom.Test, userId, guildId, apiMember({ user, roles: [roleId] }) as any);
			await cache.emojis!.set(CacheFrom.Test, emojiId, guildId, { id: emojiId, name: 'wave' } as any);
			await cache.stickers!.set(CacheFrom.Test, stickerId, guildId, {
				id: stickerId,
				name: 'hi',
				user,
			} as any);
			await cache.bans!.set(CacheFrom.Test, userId, guildId, { reason: 'rule', user } as any);
			await cache.voiceStates!.set(CacheFrom.Test, userId, guildId, apiVoiceState({ channelId, userId }) as any);
			await cache.stageInstances!.set(CacheFrom.Test, channelId, guildId, {
				id: stageId,
				guild_id: guildId,
				channel_id: channelId,
				topic: 'talk',
				privacy_level: 2,
			} as any);
			await cache.messages!.set(
				CacheFrom.Test,
				messageId,
				channelId,
				apiMessage({ id: messageId, channelId, guildId, author: user, content: 'hello' }) as any,
			);
		};

		const syncAdapter = new MemoryAdapter();
		const syncClient: any = {};
		const syncCache = new Cache(intents, syncAdapter, {}, syncClient);
		syncClient.cache = syncCache;
		await seed(syncCache);
		expect(syncCache.bans!.values('*')).toMatchObject([{ guildId, user: { id: userId } }]);

		const syncChecks = [
			[syncCache.guilds!.get(guildId), syncCache.guilds!.values(), syncCache.guilds!.bulk([guildId])],
			[syncCache.channels!.get(channelId), syncCache.channels!.values(guildId), syncCache.channels!.bulk([channelId])],
			[syncCache.roles!.get(roleId), syncCache.roles!.values(guildId), syncCache.roles!.bulk([roleId])],
			[
				syncCache.members!.get(userId, guildId),
				syncCache.members!.values(guildId),
				syncCache.members!.bulk([userId], guildId),
			],
			[syncCache.users!.get(userId), syncCache.users!.values(), syncCache.users!.bulk([userId])],
			[syncCache.emojis!.get(emojiId), syncCache.emojis!.values(guildId), syncCache.emojis!.bulk([emojiId])],
			[syncCache.stickers!.get(stickerId), syncCache.stickers!.values(guildId), syncCache.stickers!.bulk([stickerId])],
			[syncCache.bans!.get(userId, guildId), syncCache.bans!.values(guildId), syncCache.bans!.bulk([userId], guildId)],
			[
				syncCache.voiceStates!.get(userId, guildId),
				syncCache.voiceStates!.values(guildId),
				syncCache.voiceStates!.bulk([userId], guildId),
			],
			[
				syncCache.stageInstances!.get(channelId),
				syncCache.stageInstances!.values(guildId),
				syncCache.stageInstances!.bulk([channelId]),
			],
			[
				syncCache.messages!.get(messageId),
				syncCache.messages!.values(channelId),
				syncCache.messages!.bulk([messageId]),
			],
		] as const;

		for (const [single, values, bulk] of syncChecks) {
			expect(single instanceof Promise).toBe(false);
			expect(values instanceof Promise).toBe(false);
			expect(bulk instanceof Promise).toBe(false);
			expect(single).toBeDefined();
			expect((values as any[]).length).toBe(1);
			expect((bulk as any[]).length).toBe(1);
			expect((values as any[])[0].constructor).toBe((single as any).constructor);
			expect((bulk as any[])[0].constructor).toBe((single as any).constructor);
			expect((values as any[])[0].id ?? (values as any[])[0].userId).toBe((single as any).id ?? (single as any).userId);
		}
		const syncOverwrites = syncCache.overwrites!.get(channelId);
		const syncOverwritesValues = syncCache.overwrites!.values(guildId);
		expect(syncOverwrites instanceof Promise).toBe(false);
		expect(syncOverwritesValues instanceof Promise).toBe(false);
		expect(syncOverwrites![0].allow.bits).toBe(1024n);
		expect(syncOverwrites![0].deny.bits).toBe(0n);
		expect(syncOverwritesValues[0][0].allow.bits).toBe(1024n);
		expect(syncCache.members!.get('missing', guildId)).toBeUndefined();
		expect(syncCache.messages!.get('missing')).toBeUndefined();

		const backing = new MemoryAdapter();
		const asyncAdapter: Adapter = {
			isAsync: true,
			start: async () => {},
			scan: async (q: string, k?: boolean) => (k ? backing.scan(q, true) : backing.scan(q, false)),
			bulkGet: async keys => backing.bulkGet(keys),
			get: async key => backing.get(key),
			bulkSet: async entries => backing.bulkSet(entries),
			set: async (k, v, r) => backing.set(k, v, r),
			bulkPatch: async entries => backing.bulkPatch(entries),
			patch: async (k, v, r) => backing.patch(k, v, r),
			values: async to => backing.values(to),
			keys: async to => backing.keys(to),
			count: async to => backing.count(to),
			bulkRemove: async keys => backing.bulkRemove(keys),
			remove: async key => backing.remove(key),
			flush: async () => backing.flush(),
			contains: async (to, key) => backing.contains(to, key),
			getToRelationship: async to => backing.getToRelationship(to),
			removeToRelationship: async (to, keys) => backing.removeToRelationship(to, keys),
			removeRelationship: async to => backing.removeRelationship(to),
		};
		const asyncClient: any = {};
		const asyncCache = new Cache(intents, asyncAdapter, {}, asyncClient);
		asyncClient.cache = asyncCache;
		await seed(asyncCache);
		expect(await asyncCache.bans!.values('*')).toMatchObject([{ guildId, user: { id: userId } }]);

		const asyncPairs = [
			[asyncCache.guilds!.get(guildId), asyncCache.guilds!.values(), asyncCache.guilds!.bulk([guildId])],
			[
				asyncCache.channels!.get(channelId),
				asyncCache.channels!.values(guildId),
				asyncCache.channels!.bulk([channelId]),
			],
			[asyncCache.roles!.get(roleId), asyncCache.roles!.values(guildId), asyncCache.roles!.bulk([roleId])],
			[
				asyncCache.members!.get(userId, guildId),
				asyncCache.members!.values(guildId),
				asyncCache.members!.bulk([userId], guildId),
			],
			[asyncCache.users!.get(userId), asyncCache.users!.values(), asyncCache.users!.bulk([userId])],
			[asyncCache.emojis!.get(emojiId), asyncCache.emojis!.values(guildId), asyncCache.emojis!.bulk([emojiId])],
			[
				asyncCache.stickers!.get(stickerId),
				asyncCache.stickers!.values(guildId),
				asyncCache.stickers!.bulk([stickerId]),
			],
			[
				asyncCache.bans!.get(userId, guildId),
				asyncCache.bans!.values(guildId),
				asyncCache.bans!.bulk([userId], guildId),
			],
			[
				asyncCache.voiceStates!.get(userId, guildId),
				asyncCache.voiceStates!.values(guildId),
				asyncCache.voiceStates!.bulk([userId], guildId),
			],
			[
				asyncCache.stageInstances!.get(channelId),
				asyncCache.stageInstances!.values(guildId),
				asyncCache.stageInstances!.bulk([channelId]),
			],
			[
				asyncCache.messages!.get(messageId),
				asyncCache.messages!.values(channelId),
				asyncCache.messages!.bulk([messageId]),
			],
		] as const;

		for (const [singleP, valuesP, bulkP] of asyncPairs) {
			expect(singleP).toBeInstanceOf(Promise);
			expect(valuesP).toBeInstanceOf(Promise);
			expect(bulkP).toBeInstanceOf(Promise);
			const [single, values, bulk] = await Promise.all([singleP, valuesP, bulkP]);
			expect(single).toBeDefined();
			expect((values as any[]).length).toBe(1);
			expect((bulk as any[]).length).toBe(1);
			expect((values as any[])[0].constructor).toBe((single as any).constructor);
			expect((bulk as any[])[0].constructor).toBe((single as any).constructor);
		}
		const missMember = asyncCache.members!.get('missing', guildId);
		const missMessage = asyncCache.messages!.get('missing');
		expect(missMember).toBeInstanceOf(Promise);
		expect(missMessage).toBeInstanceOf(Promise);
		await expect(missMember).resolves.toBeUndefined();
		await expect(missMessage).resolves.toBeUndefined();
	});

	test('direct MemoryAdapter bulk and hydration reads bind this on stateful codecs', async () => {
		class StatefulJsonCodec {
			tag = 'v1:';
			encode(data: unknown) {
				return `${this.tag}${JSON.stringify(data)}`;
			}
			decode(raw: string) {
				return JSON.parse(raw.slice(this.tag.length));
			}
		}
		const adapter = new MemoryAdapter(new StatefulJsonCodec());
		const client: any = {};
		const cache = new Cache(intents, adapter, {}, client);
		client.cache = cache;

		const user = apiUser({ id: 'u1', username: 'codec-user' });
		await cache.members!.set(CacheFrom.Test, 'u1', 'g1', apiMember({ user, roles: [] }) as any);
		await cache.messages!.set(
			CacheFrom.Test,
			'm1',
			'c1',
			apiMessage({ id: 'm1', channelId: 'c1', guildId: 'g1', author: user, content: 'encoded' }) as any,
		);

		expect((await cache.users!.bulk(['u1']))[0]?.username).toBe('codec-user');
		expect((await cache.members!.values('g1'))[0]?.user.username).toBe('codec-user');
		expect((await cache.members!.bulk(['u1'], 'g1'))[0]?.user.username).toBe('codec-user');
		expect((await cache.messages!.values('c1'))[0]?.author.username).toBe('codec-user');
		expect((await cache.messages!.bulk(['m1']))[0]?.content).toBe('encoded');
	});
});

describe('cached structure reuse', () => {
	const guildId = 'guild-1';

	function guildPayload(name = 'guild') {
		return {
			id: guildId,
			name,
			joined_at: new Date(0).toISOString(),
			member_count: 5,
			large: false,
			unavailable: false,
			roles: [{ id: guildId, name: '@everyone', permissions: '1024', position: 0 }],
			channels: [
				{
					id: 'channel-1',
					type: ChannelType.GuildText,
					name: 'general',
					permission_overwrites: [{ id: guildId, type: 0, allow: '0', deny: '1024' }],
				},
			],
		};
	}

	async function createCache(structures: CacheStructuresOptions | undefined, adapter: Adapter = new MemoryAdapter()) {
		const client: any = {};
		const cache = new Cache(intents, adapter, {}, client);
		client.cache = cache;
		cache.configureStructures(structures);
		await cache.guilds!.set(CacheFrom.Gateway, guildId, guildPayload());
		return cache;
	}

	test('a hit returns the same instance until the entry changes', async () => {
		const cache = await createCache(true);
		const guild = cache.guilds!.get(guildId)!;
		assert.equal(guild.name, 'guild');
		assert.equal(cache.guilds!.get(guildId), guild);
		const channel = cache.channels!.get('channel-1')!;
		assert.equal((channel as { name?: string }).name, 'general');
		assert.equal(cache.channels!.get('channel-1'), channel);
		const role = cache.roles!.get(guildId)!;
		assert.equal(role.name, '@everyone');
		assert.equal(cache.roles!.get(guildId), role);
		const overwrites = cache.overwrites!.get('channel-1')!;
		assert.equal(overwrites[0]!.deny.bits, 1024n);
		assert.equal(cache.overwrites!.get('channel-1'), overwrites);
		assert.equal(cache.roles!.get('missing'), undefined);
	});

	test('without the option every read builds a new structure', async () => {
		const cache = await createCache(undefined);
		assert.notEqual(cache.guilds!.get(guildId), cache.guilds!.get(guildId));
		assert.notEqual(cache.roles!.get(guildId), cache.roles!.get(guildId));
	});

	test('patch, set, increment, and remove replace the reused structure', async () => {
		const cache = await createCache(true);

		const guild = cache.guilds!.get(guildId)!;
		await cache.guilds!.patch(CacheFrom.Gateway, guildId, { name: 'patched' });
		const patched = cache.guilds!.get(guildId)!;
		assert.notEqual(patched, guild);
		assert.equal(patched.name, 'patched');
		assert.equal(guild.name, 'guild');

		await cache.guilds!.incrementMemberCount(CacheFrom.Gateway, guildId, 1);
		const incremented = cache.guilds!.get(guildId)!;
		assert.notEqual(incremented, patched);
		assert.equal(incremented.memberCount, 6);

		const role = cache.roles!.get(guildId)!;
		await cache.roles!.set(CacheFrom.Gateway, guildId, guildId, {
			id: guildId,
			name: '@everyone',
			permissions: '0',
			position: 0,
		} as APIRole);
		const replaced = cache.roles!.get(guildId)!;
		assert.notEqual(replaced, role);
		assert.equal(replaced.permissions.bits, 0n);

		await cache.onPacket({
			op: 0,
			s: 1,
			t: GatewayDispatchEvents.ChannelUpdate,
			d: {
				id: 'channel-1',
				guild_id: guildId,
				type: ChannelType.GuildText,
				name: 'renamed',
				permission_overwrites: [{ id: guildId, type: 0, allow: '1024', deny: '0' }],
			},
		} as GatewayDispatchPayload);
		assert.equal((cache.channels!.get('channel-1') as { name?: string }).name, 'renamed');
		assert.equal(cache.overwrites!.get('channel-1')![0]!.allow.bits, 1024n);

		await cache.roles!.remove(guildId, guildId);
		assert.equal(cache.roles!.get(guildId), undefined);
		await cache.guilds!.remove(guildId);
		assert.equal(cache.guilds!.get(guildId), undefined);
		assert.equal(cache.channels!.get('channel-1'), undefined);
	});

	test('adapters with overridden mutations build a new structure on every read', async () => {
		class InPlaceAdapter extends MemoryAdapter<any> {
			override bulkPatch(entries: AdapterEntry[]) {
				for (const [key, value] of entries) {
					const current = this.get(key);
					if (current) Object.assign(current, value);
				}
			}
		}
		const inPlace = await createCache(true, new InPlaceAdapter());
		assert.notEqual(inPlace.roles!.get(guildId), inPlace.roles!.get(guildId));
		await inPlace.roles!.patch(CacheFrom.Gateway, guildId, guildId, { name: 'everyone' });
		assert.equal(inPlace.roles!.get(guildId)!.name, 'everyone');

		const limited = await createCache(true, createTestAdapter('LimitedMemoryAdapter'));
		assert.notEqual(limited.roles!.get(guildId), limited.roles!.get(guildId));
	});

	test('a MemoryAdapter codec keeps reuse and stays fresh after writes', async () => {
		const cache = await createCache(
			true,
			createTestAdapter('MemoryAdapter', { encode: JSON.stringify, decode: JSON.parse }),
		);
		const role = cache.roles!.get(guildId)!;
		assert.equal(cache.roles!.get(guildId), role);
		await cache.roles!.patch(CacheFrom.Gateway, guildId, guildId, { name: 'everyone' });
		assert.notEqual(cache.roles!.get(guildId), role);
		assert.equal(cache.roles!.get(guildId)!.name, 'everyone');
	});

	test('writing back a mutated stored payload replaces the reused structure', async () => {
		const cache = await createCache(true);
		const role = cache.roles!.get(guildId)!;
		const raw = cache.roles!.raw(guildId) as APIRole;
		raw.name = 'renamed';
		await cache.roles!.set(CacheFrom.Rest, guildId, guildId, raw);
		assert.notEqual(cache.roles!.get(guildId), role);
		assert.equal(cache.roles!.get(guildId)!.name, 'renamed');

		const overwrites = cache.overwrites!.get('channel-1')!;
		const rawOverwrites = cache.overwrites!.raw('channel-1') as APIOverwrite[];
		rawOverwrites[0]!.allow = '1024';
		await cache.overwrites!.patch(CacheFrom.Rest, 'channel-1', guildId, rawOverwrites);
		assert.notEqual(cache.overwrites!.get('channel-1'), overwrites);
		assert.equal(cache.overwrites!.get('channel-1')![0]!.allow.bits, 1024n);
	});

	test('a resource with its own key scheme never serves a stale structure', async () => {
		class PrefixedRoles extends Roles {
			override hashId(id: string) {
				return `${this.namespace}.custom-${id}`;
			}
		}
		const client: any = {};
		const cache = new Cache(intents, new MemoryAdapter(), {}, client);
		client.cache = cache;
		const roles = new PrefixedRoles(cache, client);
		cache.roles = roles;
		cache.configureStructures(true);
		await roles.set(CacheFrom.Rest, 'role-1', guildId, {
			id: 'role-1',
			name: 'old',
			permissions: '0',
			position: 1,
		} as APIRole);
		assert.equal(roles.get('role-1')!.name, 'old');
		await roles.patch(CacheFrom.Rest, 'role-1', guildId, { name: 'new' });
		assert.equal(roles.get('role-1')!.name, 'new');
	});

	test("clients sharing an adapter see each other's writes, flushes, and removals", async () => {
		const adapter = new MemoryAdapter();
		const first = await createCache(true, adapter);
		const second = await createCache(true, adapter);
		const role = first.roles!.get(guildId)!;
		assert.equal(first.roles!.get(guildId), role);
		assert.notEqual(second.roles!.get(guildId), role);

		await second.roles!.patch(CacheFrom.Gateway, guildId, guildId, { name: 'everyone' });
		assert.equal(first.roles!.get(guildId)!.name, 'everyone');

		assert.equal(first.guilds!.get(guildId)!.name, 'guild');
		adapter.removeRelationship('guild');
		assert.equal(first.guilds!.get(guildId), undefined);

		assert.ok(first.channels!.get('channel-1'));
		await second.flush();
		assert.equal(first.channels!.get('channel-1'), undefined);
		assert.equal(first.roles!.get(guildId), undefined);
	});

	test('relationship removals on the adapter drop the structures they remove', async () => {
		const cache = await createCache(true);
		const adapter = cache.adapter as MemoryAdapter<any>;
		assert.ok(cache.guilds!.get(guildId));
		adapter.removeToRelationship('guild', guildId);
		assert.equal(cache.guilds!.get(guildId), undefined);

		assert.ok(cache.roles!.get(guildId));
		adapter.removeToRelationship(`role.${guildId}`, guildId);
		assert.equal(cache.roles!.get(guildId), undefined);

		assert.ok(cache.channels!.get('channel-1'));
		adapter.removeRelationship(`channel.${guildId}`);
		assert.equal(cache.channels!.get('channel-1'), undefined);
	});

	test('swapping the adapter drops structures kept from the previous one', async () => {
		const cache = await createCache(true);
		const previous = cache.adapter;
		assert.equal(cache.roles!.get(guildId)!.name, '@everyone');

		const next = new MemoryAdapter();
		cache.adapter = next;
		assert.equal(cache.roles!.get(guildId), undefined);
		await cache.roles!.set(CacheFrom.Rest, guildId, guildId, {
			id: guildId,
			name: 'next',
			permissions: '0',
			position: 0,
		} as APIRole);
		assert.equal(cache.roles!.get(guildId)!.name, 'next');

		previous.remove(`role.${guildId}`);
		cache.adapter = previous;
		assert.equal(cache.roles!.get(guildId), undefined);
	});

	test('runtimes without WeakRef still reuse and drop structures', async () => {
		vi.stubGlobal('WeakRef', undefined);
		try {
			const cache = await createCache(true);
			const role = cache.roles!.get(guildId)!;
			assert.equal(cache.roles!.get(guildId), role);
			await cache.roles!.patch(CacheFrom.Gateway, guildId, guildId, { name: 'everyone' });
			assert.equal(cache.roles!.get(guildId)!.name, 'everyone');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	test('the client option survives a cache rebuild', async () => {
		const client = new Client({ getRC: () => ({ locations: { base: '', output: '' }, intents, token: '' }) });
		client.setServices({ cache: { structures: { roles: true } } });
		client.setServices({ cache: { disabledCache: { messages: true } } });
		await client.cache.roles!.set(CacheFrom.Rest, 'role-1', guildId, {
			id: 'role-1',
			name: 'role',
			permissions: '0',
			position: 1,
		} as APIRole);
		const role = client.cache.roles!.get('role-1')!;
		assert.equal(role.name, 'role');
		assert.equal(client.cache.roles!.get('role-1'), role);
		assert.equal(client.cache.guilds!.structures, undefined);
	});
});
