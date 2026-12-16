import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApplicationEmoji, CacheFrom, Client, GuildEmoji } from '../src/index';

const applicationId = '100000000000000001';
const guildId = '100000000000000002';
const otherGuildId = '100000000000000003';
const appEmojiId = '100000000000000004';
const guildEmojiId = '100000000000000005';
const restEmojiId = '100000000000000006';

function createClient(cache: boolean) {
	const client = new Client();
	client.setServices({ cache: cache ? {} : { disabledCache: true } });
	client.applicationId = applicationId;
	const request = vi.spyOn(client.rest, 'request').mockImplementation(async (method, url) => {
		const emoji = { id: restEmojiId, name: 'rest' };
		return (method === 'GET' && url.endsWith('/emojis') ? { items: [emoji] } : emoji) as never;
	});
	return { client, request };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('client.emojis.application', () => {
	test('targets the current application emoji routes', async () => {
		const { client, request } = createClient(false);
		const image = { data: Buffer.from([137, 80, 78, 71]), type: 'buffer' } as const;
		const route = `/applications/${applicationId}/emojis`;

		await client.emojis.application.list();
		await client.emojis.application.fetch(appEmojiId);
		await client.emojis.application.create({ name: 'app', image });
		await client.emojis.application.edit(appEmojiId, { name: 'renamed' });
		await client.emojis.application.delete(appEmojiId);

		expect(request.mock.calls.map(([method, url, options]) => [method, url, options?.body])).toEqual([
			['GET', route, undefined],
			['GET', `${route}/${appEmojiId}`, undefined],
			['POST', route, { name: 'app', image: expect.stringMatching(/^data:image\//) }],
			['PATCH', `${route}/${appEmojiId}`, { name: 'renamed' }],
			['DELETE', `${route}/${appEmojiId}`, undefined],
		]);
	});

	test('serves a cached emoji only to the shorter that owns it', async () => {
		const { client, request } = createClient(true);
		await client.cache.emojis!.set(CacheFrom.Test, guildEmojiId, guildId, { id: guildEmojiId, name: 'guild' });
		await client.cache.emojis!.set(CacheFrom.Test, appEmojiId, applicationId, { id: appEmojiId, name: 'app' });

		await expect(client.emojis.fetch(guildId, guildEmojiId)).resolves.toMatchObject({ id: guildEmojiId, guildId });
		await expect(client.emojis.application.fetch(appEmojiId)).resolves.toBeInstanceOf(ApplicationEmoji);
		expect(request).not.toHaveBeenCalled();

		await expect(client.emojis.application.fetch(guildEmojiId)).resolves.toBeInstanceOf(ApplicationEmoji);
		await expect(client.emojis.fetch(guildId, appEmojiId)).resolves.toBeInstanceOf(GuildEmoji);
		await expect(client.emojis.fetch(otherGuildId, guildEmojiId)).resolves.toMatchObject({ guildId: otherGuildId });
		expect(request.mock.calls.map(([method, url]) => [method, url])).toEqual([
			['GET', `/applications/${applicationId}/emojis/${guildEmojiId}`],
			['GET', `/guilds/${guildId}/emojis/${appEmojiId}`],
			['GET', `/guilds/${otherGuildId}/emojis/${guildEmojiId}`],
		]);
	});
});
