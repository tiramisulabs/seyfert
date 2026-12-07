import { describe, expect, test, vi } from 'vitest';
import { ChannelType, channelFrom, Guild, type StageChannel, type TextGuildChannel, type VoiceChannel } from '../src';
import { toCamelCase, toSnakeCase } from '../src/common/it/utils';

const guildId = '100000000000000001';
const channelId = '100000000000000002';

function guildPayload() {
	return {
		id: guildId,
		name: 'guild',
		owner_id: '100000000000000009',
		premium_tier: 2,
		joined_at: '2026-01-01T00:00:00.000Z',
		member_count: 3,
		large: false,
		roles: [{ id: guildId, name: '@everyone', permissions: '0' }],
		emojis: [],
		stickers: [],
		channels: [{ id: channelId, type: ChannelType.GuildText, name: 'general' }],
		members: [],
	};
}

function textChannelPayload(type = ChannelType.GuildText) {
	return {
		id: channelId,
		guild_id: guildId,
		type,
		name: 'general',
		topic: null,
		permission_overwrites: [{ id: guildId, type: 0, allow: '0', deny: '1024' }],
	};
}

describe('lazy structure properties', () => {
	test('guild method namespaces win over payload arrays with the same name', () => {
		const guild = new Guild({} as never, guildPayload() as never);

		for (const key of ['roles', 'emojis', 'stickers', 'channels', 'members'] as const) {
			expect(Array.isArray(guild[key])).toBe(false);
			expect(typeof guild[key].list).toBe('function');
		}
		expect(guild.name).toBe('guild');
		expect(guild.ownerId).toBe('100000000000000009');
		expect(guild.maxStickers).toBe(30);
		expect(guild.joinedAt).toBe(Date.parse('2026-01-01T00:00:00.000Z'));
	});

	test('a namespace is built once per instance, bound to that instance, and assignable', async () => {
		const list = vi.fn((id: string) => Promise.resolve(id));
		const client = { invites: { guilds: { list } } } as never;
		const first = new Guild(client, guildPayload() as never);
		const second = new Guild(client, { ...guildPayload(), id: '100000000000000003' } as never);

		expect(first.invites).toBe(first.invites);
		expect(first.invites).not.toBe(second.invites);
		await expect(first.invites.list()).resolves.toBe(guildId);
		await expect(second.invites.list()).resolves.toBe('100000000000000003');

		const replacement = { list: () => Promise.resolve('replaced') } as unknown as typeof first.invites;
		first.invites = replacement;
		expect(first.invites).toBe(replacement);
	});

	test('guild channels keep overwrite methods instead of the payload overwrites', () => {
		const channel = channelFrom(textChannelPayload() as never, {} as never) as TextGuildChannel;

		expect(Array.isArray(channel.permissionOverwrites)).toBe(false);
		expect(typeof channel.permissionOverwrites.fetch).toBe('function');
		expect(channel.guildId).toBe(guildId);
	});

	test('mixed channels expose every mixin member without own copies', () => {
		const text = channelFrom(textChannelPayload() as never, {} as never) as TextGuildChannel;
		const voice = channelFrom(textChannelPayload(ChannelType.GuildVoice) as never, {} as never) as VoiceChannel;
		const stage = channelFrom(textChannelPayload(ChannelType.GuildStageVoice) as never, {} as never) as StageChannel;

		for (const key of ['messages', 'pins', 'reactions', 'webhooks', 'invites'] as const) {
			expect(typeof text[key]).toBe('object');
		}
		expect(typeof text.typing).toBe('function');
		expect(typeof voice.setBitrate).toBe('function');
		expect(typeof voice.messages.write).toBe('function');
		expect(typeof stage.stage.fetch).toBe('function');
		expect(typeof stage.setTopic).toBe('function');
		expect(text.messages).toBe(text.messages);
	});

	test('reading a namespace does not change what the structure serializes to', () => {
		const guild = new Guild({} as never, guildPayload() as never);
		const before = JSON.stringify(guild, (key, value) => (key === 'client' ? undefined : value));

		guild.roles.list;
		guild.channels.list;

		expect(JSON.stringify(guild, (key, value) => (key === 'client' ? undefined : value))).toBe(before);
		expect(Object.keys(guild)).not.toContain('roles');
	});

	test('a namespace read through the prototype or a frozen instance leaves other instances working', async () => {
		const list = vi.fn((id: string) => Promise.resolve(id));
		const client = { invites: { guilds: { list } } } as never;
		void (Guild.prototype as Guild).invites;
		const frozen = Object.freeze(new Guild(client, guildPayload() as never));

		await expect(frozen.invites.list()).resolves.toBe(guildId);
		await expect(new Guild(client, guildPayload() as never).invites.list()).resolves.toBe(guildId);
	});
});

describe('case conversion', () => {
	test('renames nested keys and keeps snowflake-keyed maps intact', () => {
		const data = {
			guild_id: '1',
			resolved: { users: { '100000000000000001': { global_name: 'a' } } },
			items: [{ custom_id: 'x' }, 'plain', null],
		};

		expect(toCamelCase(data)).toEqual({
			guildId: '1',
			resolved: { users: { '100000000000000001': { globalName: 'a' } } },
			items: [{ customId: 'x' }, 'plain', null],
		});
		expect(toSnakeCase(toCamelCase(data))).toEqual(data);
	});

	test('stays correct after more distinct keys than the rename memo holds', () => {
		const data: Record<string, number> = {};
		for (let i = 0; i < 5000; i++) data[`key_${i}_x`] = i;

		const renamed = toCamelCase(data) as Record<string, number>;

		expect(Object.keys(renamed)).toHaveLength(5000);
		expect(renamed.key0X).toBe(0);
		expect(renamed.key4999X).toBe(4999);
		expect(toCamelCase({ key_0_x: 1 })).toEqual({ key0X: 1 });
	});
});
