import type { CacheFrom, ReturnCache } from '../..';
import { type GuildMemberStructure, Transformers } from '../../client/transformers';
import { fakePromise } from '../../common/it/fake-promise';
import type { APIGuildMember, APIUser } from '../../types';
import { GuildBasedResource } from './default/guild-based';
export class Members extends GuildBasedResource<any, APIGuildMember> {
	namespace = 'member';

	override parse(data: any, key: string, guild_id: string) {
		const { user, ...rest } = super.parse(data, data.user?.id ?? key, guild_id);
		return rest;
	}

	override get(id: string, guild: string): ReturnCache<GuildMemberStructure | undefined> {
		// Both reads are issued now, so an event hook observes the user as it was before its packet's cache write.
		const member = super.get(id, guild);
		const user = this.client.cache.users?.raw(id);
		return fakePromise(
			member instanceof Promise || user instanceof Promise ? Promise.all([member, user]) : ([member, user] as const),
		).then(([rawMember, rawUser]) =>
			rawMember && rawUser ? Transformers.GuildMember(this.client, rawMember, rawUser, guild) : undefined,
		);
	}

	raw(id: string, guild: string): ReturnCache<APIGuildMember | undefined> {
		return fakePromise(super.get(id, guild) as Omit<APIGuildMember, 'user'>).then(rawMember => {
			return fakePromise(this.client.cache.users?.raw(id)).then(user =>
				rawMember && user
					? {
							...rawMember,
							user,
						}
					: undefined,
			);
		});
	}

	override bulk(ids: string[], guild: string): ReturnCache<GuildMemberStructure[]> {
		return fakePromise(super.bulk(ids, guild)).then(members =>
			fakePromise(this.client.cache.users?.bulkRaw(ids)).then(users => {
				if (!users) return [];
				let usersRecord: null | Partial<Record<string, APIUser>> = {};
				for (const user of users) {
					usersRecord[user.id] = user;
				}
				const result = members
					.map(rawMember => {
						const user = usersRecord![rawMember.id];
						return user ? Transformers.GuildMember(this.client, rawMember, user, guild) : undefined;
					})
					.filter(x => x !== undefined);
				usersRecord = null;
				return result;
			}),
		);
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<Omit<APIGuildMember, 'user'>[]> {
		return super.bulk(ids, guild);
	}

	override values(guild: '*' | (string & {})): ReturnCache<GuildMemberStructure[]> {
		return fakePromise(super.values(guild)).then(members =>
			fakePromise(this.client.cache.users?.bulkRaw(members.map(member => member.id))).then(users => {
				if (!users) return [];
				let usersRecord: null | Partial<Record<string, APIUser>> = {};
				for (const user of users) {
					usersRecord[user.id] = user;
				}
				const result = members
					.map(rawMember => {
						const user = usersRecord![rawMember.id];
						return user ? Transformers.GuildMember(this.client, rawMember, user, rawMember.guild_id) : undefined;
					})
					.filter(x => x !== undefined);
				usersRecord = null;
				return result;
			}),
		);
	}

	valuesRaw(guild: string): ReturnCache<Omit<APIGuildMember, 'user'>[]> {
		return super.values(guild);
	}

	override async set(from: CacheFrom, memberId: string, guildId: string, data: any): Promise<void>;
	override async set(from: CacheFrom, memberId_dataArray: [string, any][], guildId: string): Promise<void>;
	override async set(from: CacheFrom, __keys: string | [string, any][], guild: string, data?: any) {
		const keys: [string, any][] = Array.isArray(__keys) ? __keys : [[__keys, data]];
		const bulkData: ([typeof from, 'members', any, string, string] | [typeof from, 'users', any, string])[] = [];

		for (const [id, value] of keys) {
			if (value.user) {
				bulkData.push([from, 'members', value, id, guild]);
				bulkData.push([from, 'users', value.user, id]);
			}
		}

		await this.cache.bulkSet(bulkData);
	}
}
