import type { BulkWriteKey, CacheFrom, ReturnCache } from '../..';
import { type GuildBanStructure, Transformers } from '../../client/transformers';
import { fakePromise } from '../../common/it/fake-promise';
import type { ActuallyBan, APIBan, GatewayGuildBanModifyDispatchData } from '../../types';
import { GuildBasedResource } from './default/guild-based';
export class Bans extends GuildBasedResource<any, GatewayGuildBanModifyDispatchData | APIBan> {
	namespace = 'ban';

	override parse(data: any, key: string, guild_id: string) {
		const { user, ...rest } = super.parse(data, data.user?.id ?? key, guild_id);
		return rest;
	}

	/** The banned user is read from the users cache; a ban whose user is not cached resolves to `undefined`. */
	override get(id: string, guild: string): ReturnCache<GuildBanStructure | undefined> {
		return fakePromise(super.get(id, guild)).then(rawBan =>
			fakePromise(this.cache.users?.raw(id)).then(user =>
				rawBan && user ? Transformers.GuildBan(this.client, { ...rawBan, user }, guild) : undefined,
			),
		);
	}

	raw(id: string, guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'> | undefined> {
		return super.get(id, guild);
	}

	/** Bans whose user is not cached are left out. */
	override bulk(ids: string[], guild: string): ReturnCache<GuildBanStructure[]> {
		return fakePromise(super.bulk(ids, guild)).then(bans => this.withUsers(bans, guild));
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<Omit<GatewayGuildBanModifyDispatchData | APIBan, 'user'>[]> {
		return super.bulk(ids, guild);
	}

	/** Bans whose user is not cached are left out. */
	override values(guild: '*' | (string & {})): ReturnCache<GuildBanStructure[]> {
		return fakePromise(super.values(guild)).then(bans => this.withUsers(bans, guild));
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
		return fakePromise(this.cache.users?.bulkRaw(ids)).then(users => {
			if (!users) return [];
			const usersById = new Map(users.map(user => [user.id, user]));
			return bans.flatMap(ban => {
				const user = ban && usersById.get(ban.id);
				return user ? [Transformers.GuildBan(this.client, { ...ban, user }, guild)] : [];
			});
		});
	}
}

type BanData = GatewayGuildBanModifyDispatchData | APIBan;
