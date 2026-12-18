import { apiMember, apiUser, createMockBot, mockWorld, Routes } from '@slipher/testing';
import { describe, expect, test, vi } from 'vitest';
import { GatewayIntentBits, GuildMember, PermissionFlagsBits, Transformers } from '../lib';
import { MemberShorter } from '../lib/common/shorters/members';

const guildId = '100000000000000001';
const botId = '200000000000000002';
const targetId = '300000000000000003';
const botRoleId = '400000000000000004';
const targetRoleId = '500000000000000005';

const userData = (id: string, bot = false) =>
	apiUser({
		id,
		username: `user-${id}`,
		bot,
		globalName: null,
	});

const rawRole = (id: string, position: number, permissions = 0n) => ({ id, position, permissions: `${permissions}` });

const memberData = (roles: string[]) =>
	apiMember({
		roles,
	});

const createMember = (client: any, id: string, roles: string[], bot = false) =>
	new GuildMember(client, memberData(roles), userData(id, bot), guildId);

const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(res => {
		resolve = res;
	});
	return { promise, resolve };
};

describe('GuildMember roles', () => {
	test('roles keys include the guild and permissions combine every listed role', async () => {
		const everyoneRole = rawRole(guildId, 0, PermissionFlagsBits.ViewChannel);
		const targetRole = rawRole(targetRoleId, 10, PermissionFlagsBits.SendMessages);
		const listRaw = vi.fn().mockResolvedValue([everyoneRole, targetRole]);
		const client = { roles: { listRaw } } as any;
		const member = createMember(client, targetId, [targetRoleId]);

		expect(member.roles.keys).toEqual([targetRoleId, guildId]);
		const perms = await member.roles.permissions();
		expect(perms.bits).toBe(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages);
	});

	test('highest resolves undefined when a partial role list omits the member role', async () => {
		const listRaw = vi.fn().mockResolvedValue([rawRole('unrelated-role', 99)]);
		const client = { roles: { listRaw } } as any;
		const member = createMember(client, targetId, [targetRoleId]);

		await expect(member.roles.highest()).resolves.toBeUndefined();
		expect(listRaw).toHaveBeenCalledWith(guildId, false);
	});

	test('member role helpers build only the member roles and keep the force flag', async () => {
		const guildRoles = [
			rawRole(guildId, 0, PermissionFlagsBits.ViewChannel),
			rawRole(botRoleId, 20, PermissionFlagsBits.BanMembers),
			rawRole(targetRoleId, 10, PermissionFlagsBits.SendMessages),
			...Array.from({ length: 50 }, (_, i) => rawRole(`${600000000000000000n + BigInt(i)}`, 30 + i)),
		];
		const listRaw = vi.fn().mockResolvedValue(guildRoles);
		const client = { roles: { listRaw } } as any;
		const member = createMember(client, targetId, [targetRoleId, botRoleId]);
		const build = vi.spyOn(Transformers, 'GuildRole');
		try {
			const perms = await member.roles.permissions(true);
			expect(perms.bits).toBe(
				PermissionFlagsBits.ViewChannel | PermissionFlagsBits.BanMembers | PermissionFlagsBits.SendMessages,
			);
			expect(build).not.toHaveBeenCalled();
			expect(listRaw).toHaveBeenLastCalledWith(guildId, true);

			const list = await member.roles.list();
			expect(list.map(role => role.id)).toEqual([guildId, botRoleId, targetRoleId]);
			expect(build).toHaveBeenCalledTimes(3);
			expect(listRaw).toHaveBeenLastCalledWith(guildId, false);

			build.mockClear();
			const highest = await member.roles.highest();
			expect(highest?.id).toBe(botRoleId);
			expect(build).toHaveBeenCalledTimes(1);
			expect((await member.roles.sorted()).map(role => role.id)).toEqual([botRoleId, targetRoleId, guildId]);
		} finally {
			build.mockRestore();
		}
	});

	test('member shorter sorts equal role positions by snowflake id', async () => {
		const olderRole = { id: botRoleId, position: 10 };
		const newerRole = { id: targetRoleId, position: 10 };
		const memberShorter = new MemberShorter({} as any);
		const listRoles = vi.spyOn(memberShorter, 'listRoles').mockResolvedValue([newerRole, olderRole] as any);

		await expect(memberShorter.sortRoles(guildId, targetId, true)).resolves.toEqual([olderRole, newerRole]);
		expect(listRoles).toHaveBeenCalledWith(guildId, targetId, true);
	});

	test('manageable retries forced role lookups and returns false when highest role data is missing', async () => {
		const botRole = rawRole(botRoleId, 10);
		const list = vi.fn().mockResolvedValue([botRole]);
		const client = {
			botId,
			roles: { listRaw: list },
			guilds: {
				fetchSelf: vi.fn(),
				fetch: vi.fn().mockResolvedValue({ ownerId: '900000000000000009' }),
			},
		} as any;
		const botMember = createMember(client, botId, [botRoleId], true);
		const targetMember = createMember(client, targetId, [targetRoleId]);
		client.guilds.fetchSelf.mockResolvedValue(botMember);

		await expect(targetMember.manageable()).resolves.toBe(false);
		expect(list.mock.calls.map(call => call[1])).toEqual([false, false, true, true]);
	});

	test('manageable retries when a partial cache only resolves the target everyone role', async () => {
		const everyoneRole = rawRole(guildId, 0);
		const botRole = rawRole(botRoleId, 10);
		const targetRole = rawRole(targetRoleId, 20);
		const list = vi
			.fn()
			.mockImplementation((_guildId: string, force = false) =>
				Promise.resolve(force ? [everyoneRole, botRole, targetRole] : [everyoneRole, botRole]),
			);
		const client = {
			botId,
			roles: { listRaw: list },
			guilds: {
				fetchSelf: vi.fn(),
				fetch: vi.fn().mockResolvedValue({ ownerId: '900000000000000009' }),
			},
		} as any;
		const botMember = createMember(client, botId, [botRoleId], true);
		const targetMember = createMember(client, targetId, [targetRoleId]);
		client.guilds.fetchSelf.mockResolvedValue(botMember);

		await expect(targetMember.manageable()).resolves.toBe(false);
		expect(list.mock.calls.map(call => call[1])).toEqual([false, false, true, true]);
	});

	test('manageable uses snowflake ids to resolve equal role positions', async () => {
		const everyoneRole = rawRole(guildId, 0);
		const olderRole = rawRole(botRoleId, 10);
		const newerRole = rawRole(targetRoleId, 10);
		const list = vi.fn().mockResolvedValue([everyoneRole, newerRole, olderRole]);
		const client = {
			botId,
			roles: { listRaw: list },
			guilds: {
				fetchSelf: vi.fn(),
				fetch: vi.fn().mockResolvedValue({ ownerId: '900000000000000009' }),
			},
		} as any;
		const botMember = createMember(client, botId, [botRoleId], true);
		const targetMember = createMember(client, targetId, [targetRoleId]);
		client.guilds.fetchSelf.mockResolvedValue(botMember);

		await expect(targetMember.manageable()).resolves.toBe(true);

		const lowerBotMember = createMember(client, botId, [targetRoleId], true);
		const higherTargetMember = createMember(client, targetId, [botRoleId]);
		client.guilds.fetchSelf.mockResolvedValue(lowerBotMember);

		await expect(higherTargetMember.manageable()).resolves.toBe(false);
	});

	test('permissions ignore a partial role cache unless the Guilds intent keeps it complete', async () => {
		const world = mockWorld();
		const guild = world.registerGuild({ everyonePermissions: ['ViewChannel'] });
		const role = world.registerRole(guild.id, { permissions: ['KickMembers'] });
		const target = world.registerMember(guild.id, { roles: [role.id] });
		await using bot = await createMockBot({ world });
		// Without the Guilds intent the role cache only holds REST answers, here a single edited role.
		await bot.client.cache.roles!.flush(guild.id);
		await bot.client.roles.edit(guild.id, role.id, { name: 'moderators' });
		const member = await bot.client.members.fetch(guild.id, target.user.id);

		expect((await bot.client.members.permissions(guild.id, target.user.id)).has(['ViewChannel', 'KickMembers'])).toBe(
			true,
		);
		expect((await member.fetchPermissions()).has(['ViewChannel', 'KickMembers'])).toBe(true);
		expect(bot.restCalls(Routes.fetchRoles)).toHaveLength(2);

		bot.client.cache.intents = GatewayIntentBits.Guilds;
		expect((await member.fetchPermissions()).has(['ViewChannel', 'KickMembers'])).toBe(true);
		expect(bot.restCalls(Routes.fetchRoles)).toHaveLength(2);
	});

	test('manageable starts self and guild fetches before waiting for either result', async () => {
		const everyoneRole = rawRole(guildId, 0);
		const botRole = rawRole(botRoleId, 20);
		const targetRole = rawRole(targetRoleId, 10);
		const list = vi.fn().mockResolvedValue([everyoneRole, botRole, targetRole]);
		const self = deferred<GuildMember>();
		const guild = deferred<{ ownerId: string }>();
		const client = {
			botId,
			roles: { listRaw: list },
			guilds: {
				fetchSelf: vi.fn(() => self.promise),
				fetch: vi.fn(() => guild.promise),
			},
		} as any;
		const botMember = createMember(client, botId, [botRoleId], true);
		const targetMember = createMember(client, targetId, [targetRoleId]);

		const manageable = targetMember.manageable();
		await Promise.resolve();

		expect(client.guilds.fetchSelf).toHaveBeenCalledWith(guildId, false);
		expect(client.guilds.fetch).toHaveBeenCalledWith(guildId, false);

		self.resolve(botMember);
		guild.resolve({ ownerId: '900000000000000009' });
		await expect(manageable).resolves.toBe(true);
	});
});

describe('GuildMember moderation helpers', () => {
	test('moderatable requires the bot to have ModerateMembers instead of KickMembers', async () => {
		const createClient = (botPermissions: bigint) => {
			const everyoneRole = rawRole(guildId, 0, 0n);
			const botRole = rawRole(botRoleId, 20, botPermissions);
			const targetRole = rawRole(targetRoleId, 10, 0n);
			const client = {
				botId,
				roles: { listRaw: vi.fn().mockResolvedValue([everyoneRole, botRole, targetRole]) },
				guilds: {
					fetchSelf: vi.fn(),
					fetch: vi.fn().mockResolvedValue({ ownerId: '900000000000000009' }),
				},
			};

			client.guilds.fetchSelf.mockResolvedValue(createMember(client, botId, [botRoleId], true));

			return client;
		};

		const kickOnly = createMember(createClient(PermissionFlagsBits.KickMembers), targetId, [targetRoleId]);
		await expect(kickOnly.moderatable()).resolves.toBe(false);

		const moderateOnly = createMember(createClient(PermissionFlagsBits.ModerateMembers), targetId, [targetRoleId]);
		await expect(moderateOnly.moderatable()).resolves.toBe(true);
	});

	test('timeout treats numbers as milliseconds', async () => {
		const world = mockWorld();
		const guild = world.registerGuild({ everyonePermissions: ['ModerateMembers'] });
		const target = world.registerMember(guild.id);
		await using bot = await createMockBot({ world });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
		try {
			await bot.client.members.timeout(guild.id, target.user.id, 1_500, 'brief timeout');

			expect(bot.restCalls(Routes.editMember)).toContainEqual(
				expect.objectContaining({
					params: { guildId: guild.id, userId: target.user.id },
					body: { communication_disabled_until: '2026-01-01T00:00:01.500Z' },
					reason: 'brief timeout',
				}),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	test('cached bans carry the banned user and fall back to Discord once that user is not cached', async () => {
		const world = mockWorld();
		const guild = world.registerGuild({ everyonePermissions: ['BanMembers'] });
		const user = world.registerUser({ username: 'banned' });
		const other = world.registerUser();
		world.registerBan(guild.id, { userId: user.id });
		world.registerBan(guild.id, { userId: other.id });
		await using bot = await createMockBot({ world });
		const bannedIds = async () => (await bot.client.bans.list(guild.id)).map(ban => ban.user?.id).sort();
		// Only the cached ban write can bring the banned user back into the users cache.
		await bot.client.cache.users!.remove(user.id);
		await bot.client.bans.list(guild.id);

		expect((await bot.client.bans.fetch(guild.id, user.id)).user).toMatchObject({ id: user.id, username: 'banned' });
		expect(await bannedIds()).toEqual([user.id, other.id].sort());
		expect(bot.restCalls(Routes.fetchBans)).toHaveLength(1);
		expect(bot.restCalls(Routes.fetchBan)).toHaveLength(0);

		// One ban without its cached user makes the cached list incomplete, so Discord answers it.
		await bot.client.cache.users!.remove(user.id);
		expect(await bannedIds()).toEqual([user.id, other.id].sort());
		expect(bot.restCalls(Routes.fetchBans)).toHaveLength(2);
		await bot.client.cache.users!.remove(user.id);
		expect((await bot.client.bans.fetch(guild.id, user.id)).user).toMatchObject({ id: user.id });
		expect(bot.restCalls(Routes.fetchBan)).toHaveLength(1);
	});

	test('ban shorters convert options to Discord ban body and audit reason', async () => {
		const memberWorld = mockWorld();
		const memberGuild = memberWorld.registerGuild({ everyonePermissions: ['BanMembers'] });
		const memberTarget = memberWorld.registerMember(memberGuild.id);
		await using memberBot = await createMockBot({ world: memberWorld });
		const removeMember = vi.spyOn(memberBot.client.cache.members!, 'removeIfNI');

		await memberBot.client.members.ban(memberGuild.id, memberTarget.user.id, {
			deleteMessageSeconds: 60,
			reason: 'cleanup',
		});

		expect(memberBot.restCalls(Routes.ban)).toContainEqual(
			expect.objectContaining({
				params: { guildId: memberGuild.id, userId: memberTarget.user.id },
				body: { delete_message_seconds: 60 },
				reason: 'cleanup',
			}),
		);
		expect(removeMember).toHaveBeenCalledWith('GuildModeration', memberTarget.user.id, memberGuild.id);
		expect(memberBot.world.get.ban({ guildId: memberGuild.id, userId: memberTarget.user.id })).toBeDefined();

		const banWorld = mockWorld();
		const banGuild = banWorld.registerGuild({ everyonePermissions: ['BanMembers'] });
		const banTarget = banWorld.registerMember(banGuild.id);
		await using banBot = await createMockBot({ world: banWorld });
		const removeBannedMember = vi.spyOn(banBot.client.cache.members!, 'removeIfNI');
		await banBot.client.bans.create(banGuild.id, banTarget.user.id, {
			deleteMessageSeconds: 120,
			reason: 'cleanup more',
		});

		expect(banBot.restCalls(Routes.ban)).toContainEqual(
			expect.objectContaining({
				params: { guildId: banGuild.id, userId: banTarget.user.id },
				body: { delete_message_seconds: 120 },
				reason: 'cleanup more',
			}),
		);
		expect(removeBannedMember).toHaveBeenCalledWith('GuildModeration', banTarget.user.id, banGuild.id);
		expect(banBot.world.get.ban({ guildId: banGuild.id, userId: banTarget.user.id })).toBeDefined();
	});
});
