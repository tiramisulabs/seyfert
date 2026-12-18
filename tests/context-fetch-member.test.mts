import { apiUser, chatInputInteraction, createMockBot, mockWorld, Routes } from '@slipher/testing';
import { describe, expect, test, vi } from 'vitest';
import { Command, type CommandContext, Declare, type GatewayDispatchPayload, GuildMember } from '../lib';
import { CommandContext as InternalCommandContext } from '../src/commands/applications/chatcontext';

type FetchMode = 'cache' | 'flow' | 'rest';

function fetchMemberCommand(fetchMode: FetchMode, onFetch?: (member: unknown) => void) {
	class FetchMemberCommand extends Command {
		async run(ctx: CommandContext) {
			const fetched = fetchMode === 'cache' ? ctx.fetchMember('cache') : ctx.fetchMember(fetchMode);
			onFetch?.(fetched);
			const member = await fetched;
			await ctx.write({ content: member?.user.id ?? 'none' });
		}
	}

	return Declare({ name: 'fetch-member', description: 'Fetch the invoking member' })(FetchMemberCommand);
}

function memberWorld() {
	const world = mockWorld();
	const guild = world.registerGuild();
	const user = apiUser({ username: 'author' });
	const member = world.registerMember(guild.id, { user });
	return { guild, member, user, world };
}

function createAsyncContext(guildId?: string) {
	const cacheGet = vi.fn(() => Promise.resolve(undefined));
	const fetch = vi.fn(() => Promise.resolve(undefined));
	const ctx = Object.create(InternalCommandContext.prototype);
	Object.assign(ctx, {
		interaction: { guildId, user: { id: 'author-1' } },
		client: {
			cache: { adapter: { isAsync: true }, members: { get: cacheGet } },
			members: { fetch },
		},
	});
	return { cacheGet, ctx: ctx as InternalCommandContext, fetch };
}

describe('CommandContext.fetchMember', () => {
	test('returns the invoking author member from the real cache', async () => {
		const { guild, member, user, world } = memberWorld();
		let fetchedFromCache: unknown;
		await using bot = await createMockBot({
			commands: [fetchMemberCommand('cache', member => (fetchedFromCache = member))],
			world,
		});

		const result = await bot.slash({ name: 'fetch-member', guildId: guild.id, user, member });

		expect(fetchedFromCache).toBeInstanceOf(GuildMember);
		expect(fetchedFromCache).not.toBeInstanceOf(Promise);
		expect((fetchedFromCache as GuildMember).user.id).toBe(user.id);
		expect(result.content).toBe(user.id);
		expect(bot.restCalls(Routes.fetchMember)).toHaveLength(0);
	});

	test('fetches through flow after a cache miss and through rest even with a cache hit', async () => {
		const { guild, member, user, world } = memberWorld();
		await using flowBot = await createMockBot({ commands: [fetchMemberCommand('flow')], world });
		await flowBot.client.cache.members?.remove(user.id, guild.id);

		const flowResult = await flowBot.slash({ name: 'fetch-member', guildId: guild.id, user, member });
		expect(flowResult.content).toBe(user.id);
		expect(flowBot.restCalls(Routes.fetchMember)).toContainEqual(
			expect.objectContaining({ params: { guildId: guild.id, userId: user.id } }),
		);

		await using restBot = await createMockBot({ commands: [fetchMemberCommand('rest')], world });
		const restResult = await restBot.slash({ name: 'fetch-member', guildId: guild.id, user, member });
		expect(restResult.content).toBe(user.id);
		expect(restBot.restCalls(Routes.fetchMember)).toContainEqual(
			expect.objectContaining({ params: { guildId: guild.id, userId: user.id } }),
		);
	});

	test('gateway dispatch waits for actor hydration before running the command', async () => {
		const { guild, member, user, world } = memberWorld();
		let cached: unknown;
		let fetched: unknown;
		const run = vi.fn(async (ctx: CommandContext) => {
			cached = ctx.fetchMember('cache');
			fetched = await ctx.fetchMember();
		});
		class FetchMemberCommand extends Command {
			run = run;
		}
		await using bot = await createMockBot({
			commands: [Declare({ name: 'fetch-member', description: 'Fetch the invoking member' })(FetchMemberCommand)],
			world,
		});
		await bot.client.cache.members?.remove(user.id, guild.id);
		await bot.client.cache.users?.remove(user.id);
		let release!: () => void;
		const gate = new Promise<void>(resolve => (release = resolve));
		const adapter = bot.client.cache.adapter;
		const bulkPatch = adapter.bulkPatch.bind(adapter);
		const patch = vi.spyOn(adapter, 'bulkPatch').mockImplementationOnce(async entries => {
			await gate;
			await bulkPatch(entries);
		});
		const pending = (
			bot.client as unknown as {
				onPacket(shardId: number, packet: GatewayDispatchPayload): Promise<unknown>;
			}
		).onPacket(0, {
			op: 0,
			s: 1,
			t: 'INTERACTION_CREATE',
			d: chatInputInteraction({ name: 'fetch-member', guildId: guild.id, user, member }),
		} as GatewayDispatchPayload);

		try {
			await new Promise<void>(resolve => setImmediate(resolve));
			expect(run).not.toHaveBeenCalled();
		} finally {
			release();
			patch.mockRestore();
			await pending;
		}

		expect(run).toHaveBeenCalledOnce();
		expect(cached).toBeInstanceOf(GuildMember);
		expect(cached).not.toBeInstanceOf(Promise);
		expect(fetched).toMatchObject({ user: { id: user.id } });
		expect(bot.restCalls(Routes.fetchMember)).toHaveLength(0);
	});

	test('returns undefined outside guilds without fetching and preserves async cache promises', async () => {
		await using bot = await createMockBot({ commands: [fetchMemberCommand('rest')] });
		const result = await bot.slash({ name: 'fetch-member', guildId: null });
		expect(result.content).toBe('none');
		expect(bot.restCalls(Routes.fetchMember)).toHaveLength(0);

		const inGuild = createAsyncContext('guild-1');
		const guildCached = inGuild.ctx.fetchMember('cache');
		expect(guildCached).toBeInstanceOf(Promise);
		await expect(guildCached).resolves.toBeUndefined();
		expect(inGuild.cacheGet).toHaveBeenCalledWith('author-1', 'guild-1');
		expect(inGuild.fetch).not.toHaveBeenCalled();

		const outsideGuild = createAsyncContext();
		const dmCached = outsideGuild.ctx.fetchMember('cache');
		expect(dmCached).toBeInstanceOf(Promise);
		await expect(dmCached).resolves.toBeUndefined();
		expect(outsideGuild.cacheGet).not.toHaveBeenCalled();
		expect(outsideGuild.fetch).not.toHaveBeenCalled();
	});
});
