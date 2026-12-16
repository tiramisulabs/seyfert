import type { ApplicationEmojiStructure, ReturnCache } from '../..';
import { type GuildEmojiStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIApplicationEmoji, APIEmoji } from '../../types';
import { GuildRelatedResource } from './default/guild-related';
import { mapRead } from './default/read';

type CachedEmoji = APIEmoji & { id: string; guild_id: string };

function buildEmoji(raw: CachedEmoji | undefined, client: UsingClient) {
	if (!raw) return undefined;
	if (raw.guild_id === client.applicationId) return Transformers.ApplicationEmoji(client, raw as APIApplicationEmoji);
	return Transformers.GuildEmoji(client, raw, raw.guild_id);
}

function mapEmojis(emojis: CachedEmoji[], client: UsingClient): (GuildEmojiStructure | ApplicationEmojiStructure)[] {
	const len = emojis.length;
	const out = new Array<GuildEmojiStructure | ApplicationEmojiStructure>(len);
	for (let i = 0; i < len; i++) out[i] = buildEmoji(emojis[i]!, client)!;
	return out;
}

export class Emojis extends GuildRelatedResource<any, APIEmoji | APIApplicationEmoji> {
	namespace = 'emoji';

	override get(id: string): ReturnCache<GuildEmojiStructure | ApplicationEmojiStructure | undefined> {
		return mapRead(super.get(id), buildEmoji, this.client);
	}

	raw(id: string): ReturnCache<CachedEmoji | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<(GuildEmojiStructure | ApplicationEmojiStructure)[]> {
		return mapRead(super.bulk(ids) as (APIEmoji & { id: string; guild_id: string })[], mapEmojis, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<(APIEmoji & { id: string; guild_id: string })[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<(GuildEmojiStructure | ApplicationEmojiStructure)[]> {
		return mapRead(super.values(guild) as (APIEmoji & { id: string; guild_id: string })[], mapEmojis, this.client);
	}

	valuesRaw(
		guild: string,
	): ReturnCache<(((APIEmoji & { id: string }) | APIApplicationEmoji) & { guild_id: string })[]> {
		return super.values(guild);
	}
}
