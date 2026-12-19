import { createMockBot, mockWorld, Routes } from '@slipher/testing';
import { describe, expect, test } from 'vitest';
import {
	CacheFrom,
	Client,
	GatewayIntentBits,
	LimitedMemoryAdapter,
	MemoryAdapter,
	OverwriteType,
	PermissionFlagsBits,
} from '../lib';

describe('channel overwrites endpoint', () => {
	test('channel edits preserve guild ownership', async () => {
		const world = mockWorld();
		const guild = world.registerGuild();
		const role = world.registerRole(guild.id);
		const channel = world.registerChannel(guild.id, {
			overwrites: [{ id: role.id, type: 'role', allow: ['KickMembers'], deny: [] }],
		});
		const client = new Client();
		const adapter = new MemoryAdapter();
		client.setServices({ cache: { adapter } });
		await using bot = await createMockBot({ world, client });
		client.cache.intents = 0;
		const raw = await client.channels.raw(channel.id, true);
		bot.rest.intercept(Routes.editChannel, () => ({ ...raw, name: 'edited', permission_overwrites: [] }));

		await client.channels.edit(channel.id, { name: 'edited', permission_overwrites: [] });

		expect(await client.cache.channels?.raw(channel.id)).toMatchObject({ guild_id: guild.id, name: 'edited' });
		expect((await client.cache.overwrites?.raw(channel.id)) ?? undefined).toBeUndefined();
		expect(await client.cache.overwrites?.count(guild.id)).toBe(0);
		expect(adapter.buckets.has('overwrite')).toBe(false);
		expect(await client.cache.channels?.keys('@me')).toEqual([]);
		expect(await client.cache.overwrites?.keys('@me')).toEqual([]);

		client.cache.intents = GatewayIntentBits.Guilds;
		const overwrites = [{ id: role.id, type: OverwriteType.Role, allow: '2', deny: '0' }];
		bot.rest.intercept(Routes.editChannel, () => ({ ...raw, name: 'pending', permission_overwrites: overwrites }));
		await client.channels.edit(channel.id, { name: 'pending', permission_overwrites: overwrites });
		expect(await client.cache.channels?.raw(channel.id)).toMatchObject({ name: 'edited' });
		expect((await client.cache.overwrites?.raw(channel.id)) ?? undefined).toBeUndefined();

		await client.cache.guilds?.remove(guild.id);
		expect(adapter.scan('channel.*')).toEqual([]);
		expect(adapter.scan('overwrite.*')).toEqual([]);
	});

	test('gateway updates that clear every overwrite restore the member permissions they denied', async () => {
		const world = mockWorld();
		const guild = world.registerGuild({ everyonePermissions: ['ViewChannel'] });
		const role = world.registerRole(guild.id);
		const channel = world.registerChannel(guild.id, {
			overwrites: [{ id: role.id, type: 'role', allow: [], deny: ['ViewChannel'] }],
		});
		const member = world.registerMember(guild.id, { roles: [role.id] });
		await using bot = await createMockBot({ world });
		const { client } = bot;
		const raw = await client.channels.raw(channel.id, true);
		const guildMember = await client.members.fetch(guild.id, member.user.id);
		const canView = async () =>
			(await client.channels.memberPermissions(channel.id, guildMember)).has([PermissionFlagsBits.ViewChannel]);
		expect(await canView()).toBe(false);

		// An absent field carries no overwrite information and keeps the cached overwrites.
		const { permission_overwrites: _overwrites, ...withoutOverwrites } = raw as typeof raw & {
			permission_overwrites: unknown;
		};
		await client.events.runEvent('CHANNEL_UPDATE', client, { ...withoutOverwrites, name: 'renamed' }, 0);
		expect(await canView()).toBe(false);

		await client.events.runEvent('CHANNEL_UPDATE', client, { ...raw, permission_overwrites: [] }, 0);
		expect((await client.cache.overwrites?.raw(channel.id)) ?? undefined).toBeUndefined();
		expect(await client.cache.overwrites?.count(guild.id)).toBe(0);
		expect(await canView()).toBe(true);
	});

	test.each(['MemoryAdapter', 'LimitedMemoryAdapter'] as const)(
		'a guild snapshot with an empty overwrite list replaces the cached overwrites (%s)',
		async kind => {
			const world = mockWorld();
			const guild = world.registerGuild();
			const role = world.registerRole(guild.id);
			const channel = world.registerChannel(guild.id, {
				overwrites: [{ id: role.id, type: 'role', allow: [], deny: ['ViewChannel'] }],
			});
			const client = new Client();
			client.setServices({
				cache: { adapter: kind === 'MemoryAdapter' ? new MemoryAdapter() : new LimitedMemoryAdapter() },
			});
			await using _bot = await createMockBot({ world, client });
			const raw = await client.channels.raw(channel.id, true);
			expect(await client.cache.overwrites?.raw(channel.id)).toHaveLength(1);

			await client.events.runEvent(
				'GUILD_CREATE',
				client,
				{ ...(await client.guilds.raw(guild.id)), channels: [{ ...raw, permission_overwrites: [] }] },
				0,
			);

			expect((await client.cache.overwrites?.raw(channel.id)) ?? undefined).toBeUndefined();
			expect(await client.cache.overwrites?.count(guild.id)).toBe(0);
			if (client.cache.adapter instanceof MemoryAdapter) {
				expect(client.cache.adapter.buckets.has('overwrite')).toBe(false);
			}
		},
	);

	test.each(['MemoryAdapter', 'LimitedMemoryAdapter'] as const)(
		'guild snapshots do not cache empty overwrite entries for channels without overwrites (%s)',
		async kind => {
			const world = mockWorld();
			const guild = world.registerGuild();
			const emptyChannel = world.registerChannel(guild.id);
			const role = world.registerRole(guild.id);
			const restrictedChannel = world.registerChannel(guild.id, {
				overwrites: [{ id: role.id, type: 'role', allow: [], deny: ['ViewChannel'] }],
			});
			const client = new Client();
			const adapter = kind === 'MemoryAdapter' ? new MemoryAdapter() : new LimitedMemoryAdapter();
			client.setServices({ cache: { adapter } });
			await using _bot = await createMockBot({ world, client });

			expect((await client.cache.overwrites?.raw(emptyChannel.id)) ?? undefined).toBeUndefined();
			expect(await client.cache.overwrites?.raw(restrictedChannel.id)).toHaveLength(1);
			expect(await client.cache.overwrites?.count(guild.id)).toBe(1);
			expect(await client.cache.overwrites?.keys(guild.id)).toEqual([`overwrite.${restrictedChannel.id}`]);
		},
	);

	test('edit and delete overwrite keeps the real cache and world in sync', async () => {
		const world = mockWorld();
		const guild = world.registerGuild({ everyonePermissions: ['ManageRoles'] });
		const channel = world.registerChannel(guild.id);
		const member = world.registerMember(guild.id);
		await using bot = await createMockBot({ world });

		await bot.client.channels.editOverwrite(
			channel.id,
			member.user.id,
			{ allow: ['KickMembers'], deny: ['BanMembers'], type: OverwriteType.Member },
			{ guildId: guild.id, reason: 'set overwrite' },
		);

		expect(await bot.client.cache.overwrites?.raw(channel.id)).toEqual([
			{ allow: '2', deny: '4', guild_id: guild.id, id: member.user.id, type: OverwriteType.Member },
		]);
		expect(bot.world.get.channel({ id: channel.id }).overwrites).toEqual([
			{ allow: '2', deny: '4', id: member.user.id, type: OverwriteType.Member },
		]);
		expect(bot.restCalls(Routes.editChannelPermissions)).toContainEqual(
			expect.objectContaining({
				params: { channelId: channel.id, overwriteId: member.user.id },
				body: { allow: '2', deny: '4', type: OverwriteType.Member },
				reason: 'set overwrite',
			}),
		);

		await bot.client.channels.deleteOverwrite(channel.id, member.user.id, {
			guildId: guild.id,
			reason: 'remove overwrite',
		});

		expect((await bot.client.cache.overwrites?.raw(channel.id)) ?? undefined).toBeUndefined();
		expect(bot.world.get.channel({ id: channel.id }).overwrites).toEqual([]);
		expect(bot.restCalls(Routes.deleteChannelPermission)).toContainEqual(
			expect.objectContaining({
				params: { channelId: channel.id, overwriteId: member.user.id },
				reason: 'remove overwrite',
			}),
		);
	});

	test('raw channel rehydrates overwrites without mutating cached channel data', async () => {
		const world = mockWorld();
		const guild = world.registerGuild();
		const role = world.registerRole(guild.id);
		const channel = world.registerChannel(guild.id, {
			overwrites: [{ id: role.id, type: 'role', allow: ['KickMembers'], deny: ['BanMembers'] }],
		});
		await using bot = await createMockBot({ world });

		const raw = await bot.client.channels.raw(channel.id);
		const cachedRaw = await bot.client.cache.channels?.raw(channel.id);

		expect(raw).toMatchObject({
			guild_id: guild.id,
			permission_overwrites: [{ guild_id: guild.id, id: role.id }],
		});
		expect(cachedRaw).not.toHaveProperty('permission_overwrites');
	});

	test.each(['MemoryAdapter', 'LimitedMemoryAdapter'] as const)(
		'batch overwrite writes remove emptied entries and keep later non-empty updates (%s)',
		async kind => {
			const client = new Client();
			const adapter = kind === 'MemoryAdapter' ? new MemoryAdapter() : new LimitedMemoryAdapter();
			client.setServices({ cache: { adapter } });
			const overwrite = { id: 'role-1', type: OverwriteType.Role, allow: '2', deny: '0' };

			await client.cache.overwrites?.set(
				CacheFrom.Test,
				[
					['ch-clear', [overwrite]],
					['ch-restore', [overwrite]],
				],
				'guild-1',
			);
			await client.cache.overwrites?.set(
				CacheFrom.Test,
				[
					['ch-clear', []],
					['ch-restore', []],
					['ch-restore', [overwrite]],
					['ch-never', []],
				],
				'guild-1',
			);

			expect((await client.cache.overwrites?.raw('ch-clear')) ?? undefined).toBeUndefined();
			expect((await client.cache.overwrites?.raw('ch-never')) ?? undefined).toBeUndefined();
			expect(await client.cache.overwrites?.raw('ch-restore')).toHaveLength(1);
			expect(await client.cache.overwrites?.count('guild-1')).toBe(1);

			await client.cache.bulkSet([
				[CacheFrom.Test, 'overwrites', [], 'ch-restore', 'guild-1'],
				[CacheFrom.Test, 'overwrites', [], 'ch-never-2', 'guild-1'],
			]);

			expect((await client.cache.overwrites?.raw('ch-restore')) ?? undefined).toBeUndefined();
			expect(await client.cache.overwrites?.count('guild-1')).toBe(0);
		},
	);
});
