import type { BulkWriteKey, CacheFrom, ReturnCache } from '../..';
import { type GuildBanStructure, Transformers } from '../../client/transformers';
import type { ActuallyBan, APIBan, GatewayGuildBanModifyDispatchData } from '../../types';
import { GuildBasedResource } from './default/guild-based';
import { mapRead } from './default/read';

export class Bans extends GuildBasedResource<any, GatewayGuildBanModifyDispatchData | APIBan> {
	namespace = 'ban';

	override parse(data: any, key: string, guild_id: string) {
		const { user, ...rest } = super.parse(data, data.user?.id ?? key, guild_id);
		return rest;
	}

	/** The banned user is read from the users cache; a ban whose user is not cached resolves to `undefined`. */
	override get(id: string, guild: string): ReturnCache<GuildBanStructure | undefined> {
		return mapRead(super.get(id, guild), ban => {
			if (!ban) return undefined;
			return mapRead(this.cache.users?.raw(id), user =>
				user ? Transformers.GuildBan(this.client, { ...ban, user }, guild) : undefined,
			);
		});
	}

	raw(id: string, guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'> | undefined> {
		return super.get(id, guild);
	}

	/** Bans whose user is not cached are left out. */
	override bulk(ids: string[], guild: string): ReturnCache<GuildBanStructure[]> {
		return mapRead(super.bulk(ids, guild), bans => this.withUsers(bans, guild));
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'>[]> {
		return super.bulk(ids, guild);
	}

	/** Bans whose user is not cached are left out. */
	override values(guild: '*' | (string & {})): ReturnCache<GuildBanStructure[]> {
		return mapRead(super.values(guild), bans => this.withUsers(bans, guild));
	}

	valuesRaw(guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'>[]> {
		return super.values(guild);
	}

	// `parse` strips the user from the ban entry, so it is kept in the users cache, as members do.
	override async set(from: CacheFrom, userId: string, guildId: string, data: BanData): Promise<void>;
	override async set(from: CacheFrom, userId_dataArray: [string, BanData][], guildId: string): Promise<void>;
	override async set(from: CacheFrom, __keys: string | [string, BanData][], guild: string, data?: BanData) {
		const keys: [string, BanData][] = Array.isArray(__keys) ? __keys : [[__keys, data!]];
		const bulkData: BulkWriteKey[] = [];

		for (const [id, value] of keys) {
			bulkData.push([from, 'bans', value, id, guild]);
			if (value.user) bulkData.push([from, 'users', value.user, value.user.id]);
		}

		await this.cache.bulkSet(bulkData);
	}

	private withUsers(bans: (ActuallyBan | undefined)[], guild: string): ReturnCache<GuildBanStructure[]> {
		const ids = bans.flatMap(ban => (ban ? [ban.id] : []));
		return mapRead(this.cache.users?.bulkRaw(ids), users => {
			if (!users) return [];
			const usersById = new Map(users.map(user => [user.id, user]));
			const result: GuildBanStructure[] = [];
			for (const ban of bans) {
				if (!ban) continue;
				const user = usersById.get(ban.id);
				if (user)
					result.push(Transformers.GuildBan(this.client, { ...ban, user }, guild === '*' ? ban.guild_id : guild));
			}
			return result;
		});
	}
}

type BanData = GatewayGuildBanModifyDispatchData | APIBan;
