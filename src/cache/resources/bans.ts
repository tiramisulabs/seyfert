import type { ReturnCache } from '../..';
import { type GuildBanStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIBan, GatewayGuildBanModifyDispatchData } from '../../types';
import { GuildBasedResource } from './default/guild-based';
import { mapRead } from './default/read';

function mapBans(client: UsingClient, bans: any[], guild: string): GuildBanStructure[] {
	const result: GuildBanStructure[] = [];
	for (let i = 0; i < bans.length; i++) {
		const rawBan = bans[i];
		if (rawBan) result.push(Transformers.GuildBan(client, rawBan, guild === '*' ? (rawBan.guild_id ?? guild) : guild));
	}
	return result;
}

export class Bans extends GuildBasedResource<any, GatewayGuildBanModifyDispatchData | APIBan> {
	namespace = 'ban';

	override parse(data: any, key: string, guild_id: string) {
		const { user, ...rest } = super.parse(data, data.user?.id ?? key, guild_id);
		return rest;
	}

	override get(id: string, guild: string): ReturnCache<GuildBanStructure | undefined> {
		return mapRead(super.get(id, guild), rawBan =>
			rawBan ? Transformers.GuildBan(this.client, rawBan, guild) : undefined,
		);
	}

	raw(id: string, guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'> | undefined> {
		return super.get(id, guild);
	}

	override bulk(ids: string[], guild: string): ReturnCache<GuildBanStructure[]> {
		return mapRead(super.bulk(ids, guild), bans => mapBans(this.client, bans, guild));
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'>[]> {
		return super.bulk(ids, guild);
	}

	override values(guild: '*' | (string & {})): ReturnCache<GuildBanStructure[]> {
		return mapRead(super.values(guild), bans => mapBans(this.client, bans, guild));
	}

	valuesRaw(guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'>[]> {
		return super.values(guild);
	}
}
