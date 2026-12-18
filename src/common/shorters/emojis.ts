import { resolveImage } from '../../builders';
import { CacheFrom } from '../../cache';
import { type ApplicationEmojiStructure, type GuildEmojiStructure, Transformers } from '../../client/transformers';
import type {
	APIApplicationEmoji,
	APIEmoji,
	RESTPatchAPIApplicationEmojiJSONBody,
	RESTPatchAPIGuildEmojiJSONBody,
	RESTPostAPIGuildEmojiJSONBody,
} from '../../types';
import type { ApplicationEmojiResolvable, ImageResolvable } from '../types/resolvables';
import type { OmitInsert } from '../types/util';
import { BaseShorter } from './base';

export class ApplicationEmojiShorter extends BaseShorter {
	/**
	 * Retrieves the emojis owned by the current application.
	 * @param force Whether to force fetching emojis from the API even if they exist in the cache.
	 * @returns A Promise that resolves to an array of application emojis.
	 */
	async list(force = false): Promise<ApplicationEmojiStructure[]> {
		if (!force) {
			const cached = (await this.client.cache.emojis?.values(this.client.applicationId)) as
				| ApplicationEmojiStructure[]
				| undefined;
			if (cached?.length) return cached;
		}
		const data = await this.client.proxy.applications(this.client.applicationId).emojis.get();
		await this.client.cache.emojis?.set(
			CacheFrom.Rest,
			data.items.map<[string, APIApplicationEmoji]>(e => [e.id, e]),
			this.client.applicationId,
		);
		return data.items.map(e => Transformers.ApplicationEmoji(this.client, e));
	}

	/**
	 * Creates a new emoji owned by the current application.
	 * @param body The data for creating the emoji.
	 * @returns A Promise that resolves to the created emoji.
	 */
	async create(body: ApplicationEmojiResolvable): Promise<ApplicationEmojiStructure> {
		const data = await this.client.proxy
			.applications(this.client.applicationId)
			.emojis.post({ body: { ...body, image: await resolveImage(body.image) } });
		await this.client.cache.emojis?.set(CacheFrom.Rest, data.id, this.client.applicationId, data);
		return Transformers.ApplicationEmoji(this.client, data);
	}

	/**
	 * Fetches an application emoji by its ID.
	 * @param emojiId The ID of the emoji to fetch.
	 * @param force Whether to force fetching the emoji from the API even if it exists in the cache.
	 * @returns A Promise that resolves to the fetched emoji.
	 */
	async fetch(emojiId: string, force = false): Promise<ApplicationEmojiStructure> {
		if (!force) {
			const cached = await this.client.cache.emojis?.raw(emojiId);
			if (cached?.guild_id === this.client.applicationId)
				return Transformers.ApplicationEmoji(this.client, cached as APIApplicationEmoji);
		}
		const data = await this.client.proxy.applications(this.client.applicationId).emojis(emojiId).get();
		await this.client.cache.emojis?.set(CacheFrom.Rest, data.id, this.client.applicationId, data);
		return Transformers.ApplicationEmoji(this.client, data);
	}

	/**
	 * Deletes an application emoji.
	 * @param emojiId The ID of the emoji to delete.
	 */
	async delete(emojiId: string) {
		await this.client.proxy.applications(this.client.applicationId).emojis(emojiId).delete();
		await this.client.cache.emojis?.remove(emojiId, this.client.applicationId);
	}

	/**
	 * Edits an application emoji.
	 * @param emojiId The ID of the emoji to edit.
	 * @param body The data to update the emoji with.
	 * @returns A Promise that resolves to the edited emoji.
	 */
	async edit(emojiId: string, body: RESTPatchAPIApplicationEmojiJSONBody): Promise<ApplicationEmojiStructure> {
		const data = await this.client.proxy.applications(this.client.applicationId).emojis(emojiId).patch({ body });
		await this.client.cache.emojis?.patch(CacheFrom.Rest, emojiId, this.client.applicationId, data);
		return Transformers.ApplicationEmoji(this.client, data);
	}
}

export class EmojiShorter extends BaseShorter {
	/**
	 * Emojis owned by the current application, usable by the bot in any guild or DM.
	 */
	readonly application = new ApplicationEmojiShorter(this.client);

	/**
	 * Retrieves a list of emojis in the guild.
	 * @param guildId The ID of the guild.
	 * @param force Whether to force fetching emojis from the API even if they exist in the cache.
	 * @returns A Promise that resolves to an array of emojis.
	 */
	async list(guildId: string, force = false): Promise<GuildEmojiStructure[]> {
		if (!force) {
			const cached = (await this.client.cache.emojis?.values(guildId)) as GuildEmojiStructure[] | undefined;
			if (cached?.length) return cached;
		}
		const emojis = await this.client.proxy.guilds(guildId).emojis.get();
		await this.client.cache.emojis?.set(
			CacheFrom.Rest,
			emojis.map<[string, APIEmoji]>(x => [x.id!, x]),
			guildId,
		);
		return emojis.map(m => Transformers.GuildEmoji(this.client, m, guildId));
	}

	/**
	 * Creates a new emoji in the guild.
	 * @param guildId The ID of the guild.
	 * @param body The data for creating the emoji.
	 * @param reason The reason for creating the emoji.
	 * @returns A Promise that resolves to the created emoji.
	 */
	async create(
		guildId: string,
		body: OmitInsert<RESTPostAPIGuildEmojiJSONBody, 'image', { image: ImageResolvable }>,
		reason?: string,
	): Promise<GuildEmojiStructure> {
		const bodyResolved = { ...body, image: await resolveImage(body.image) };
		const emoji = await this.client.proxy.guilds(guildId).emojis.post({
			body: bodyResolved,
			reason,
		});

		await this.client.cache.emojis?.setIfNI(CacheFrom.Rest, 'GuildExpressions', emoji.id!, guildId, emoji);

		return Transformers.GuildEmoji(this.client, emoji, guildId);
	}

	/**
	 * Fetches an emoji by its ID.
	 * @param guildId The ID of the guild.
	 * @param emojiId The ID of the emoji to fetch.
	 * @param force Whether to force fetching the emoji from the API even if it exists in the cache.
	 * @returns A Promise that resolves to the fetched emoji.
	 */
	async fetch(guildId: string, emojiId: string, force = false): Promise<GuildEmojiStructure> {
		if (!force) {
			const cached = await this.client.cache.emojis?.raw(emojiId);
			if (cached?.guild_id === guildId) return Transformers.GuildEmoji(this.client, cached, guildId);
		}
		const emoji = await this.client.proxy.guilds(guildId).emojis(emojiId).get();
		await this.client.cache.emojis?.set(CacheFrom.Rest, emoji.id!, guildId, emoji);
		return Transformers.GuildEmoji(this.client, emoji, guildId);
	}

	/**
	 * Deletes an emoji from the guild.
	 * @param guildId The ID of the guild.
	 * @param emojiId The ID of the emoji to delete.
	 * @param reason The reason for deleting the emoji.
	 */
	async delete(guildId: string, emojiId: string, reason?: string) {
		await this.client.proxy.guilds(guildId).emojis(emojiId).delete({ reason });
		await this.client.cache.emojis?.removeIfNI('GuildExpressions', emojiId, guildId);
	}

	/**
	 * Edits an emoji in the guild.
	 * @param guildId The ID of the guild.
	 * @param emojiId The ID of the emoji to edit.
	 * @param body The data to update the emoji with.
	 * @param reason The reason for editing the emoji.
	 * @returns A Promise that resolves to the edited emoji.
	 */
	async edit(
		guildId: string,
		emojiId: string,
		body: RESTPatchAPIGuildEmojiJSONBody,
		reason?: string,
	): Promise<GuildEmojiStructure> {
		const emoji = await this.client.proxy.guilds(guildId).emojis(emojiId).patch({ body, reason });
		await this.client.cache.emojis?.setIfNI(CacheFrom.Rest, 'GuildExpressions', emoji.id!, guildId, emoji);
		return Transformers.GuildEmoji(this.client, emoji, guildId);
	}
}
