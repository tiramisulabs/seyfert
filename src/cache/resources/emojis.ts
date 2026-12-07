import type { ApplicationEmojiStructure, ReturnCache } from '../..';
import { type GuildEmojiStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIApplicationEmoji, APIEmoji } from '../../types';
import { GuildRelatedResource } from './default/guild-related';

function mapEmojis(
	client: UsingClient,
	emojis: (APIEmoji & { id: string; guild_id: string })[],
): (GuildEmojiStructure | ApplicationEmojiStructure)[] {
	const len = emojis.length;
	const appId = client.applicationId;
	const out = new Array<GuildEmojiStructure | ApplicationEmojiStructure>(len);
	for (let i = 0; i < len; i++) {
		const rawEmoji = emojis[i]!;
		out[i] =
			rawEmoji.guild_id === appId
				? Transformers.ApplicationEmoji(client, rawEmoji as APIApplicationEmoji)
				: Transformers.GuildEmoji(client, rawEmoji, rawEmoji.guild_id);
	}
	return out;
}

export class Emojis extends GuildRelatedResource<any, APIEmoji | APIApplicationEmoji> {
	namespace = 'emoji';

	override get(id: string): ReturnCache<GuildEmojiStructure | ApplicationEmojiStructure | undefined> {
		const raw = super.get(id);
		if (raw instanceof Promise) {
			return raw.then(rawEmoji => {
				if (!rawEmoji) return undefined;
				if (rawEmoji.guild_id === this.client.applicationId)
					return Transformers.ApplicationEmoji(this.client, rawEmoji);
				return Transformers.GuildEmoji(this.client, rawEmoji, rawEmoji.guild_id);
			}) as never;
		}
		if (!raw) return undefined as ReturnCache<GuildEmojiStructure | ApplicationEmojiStructure | undefined>;
		if (raw.guild_id === this.client.applicationId)
			return Transformers.ApplicationEmoji(this.client, raw) as ReturnCache<
				GuildEmojiStructure | ApplicationEmojiStructure | undefined
			>;
		return Transformers.GuildEmoji(this.client, raw, raw.guild_id) as ReturnCache<
			GuildEmojiStructure | ApplicationEmojiStructure | undefined
		>;
	}

	raw(id: string): ReturnCache<APIEmoji | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<(GuildEmojiStructure | ApplicationEmojiStructure)[]> {
		const raw = super.bulk(ids) as
			| (APIEmoji & { id: string; guild_id: string })[]
			| Promise<(APIEmoji & { id: string; guild_id: string })[]>;
		if (raw instanceof Promise) {
			return raw.then(emojis => mapEmojis(this.client, emojis)) as never;
		}
		return mapEmojis(this.client, raw) as ReturnCache<(GuildEmojiStructure | ApplicationEmojiStructure)[]>;
	}

	bulkRaw(ids: string[]): ReturnCache<(APIEmoji & { id: string; guild_id: string })[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<(GuildEmojiStructure | ApplicationEmojiStructure)[]> {
		const raw = super.values(guild) as
			| (APIEmoji & { id: string; guild_id: string })[]
			| Promise<(APIEmoji & { id: string; guild_id: string })[]>;
		if (raw instanceof Promise) {
			return raw.then(emojis => mapEmojis(this.client, emojis)) as never;
		}
		return mapEmojis(this.client, raw) as ReturnCache<(GuildEmojiStructure | ApplicationEmojiStructure)[]>;
	}

	valuesRaw(
		guild: string,
	): ReturnCache<(((APIEmoji & { id: string }) | APIApplicationEmoji) & { guild_id: string })[]> {
		return super.values(guild);
	}
}
