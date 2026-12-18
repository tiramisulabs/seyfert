import type { CacheFrom, ReturnCache } from '../..';
import { type GuildMemberStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIGuildMember, APIUser } from '../../types';
import { bucketKeyOf } from '../adapters/shared';
import { GuildBasedResource } from './default/guild-based';
import { isDirectMemoryBulkGet, mapRead, usesDefaultKeys } from './default/read';
import { Users } from './users';

const defaultUsersBulkRaw = Users.prototype.bulkRaw;

function joinMembersAndUsers(
	client: UsingClient,
	members: any[],
	users: APIUser[] | undefined,
	guildOverride?: string,
): GuildMemberStructure[] {
	if (!users?.length) return [];
	const userMap = new Map<string, APIUser>();
	for (let i = 0; i < users.length; i++) {
		const user = users[i]!;
		userMap.set(user.id, user);
	}
	const result: GuildMemberStructure[] = [];
	for (let i = 0; i < members.length; i++) {
		const rawMember = members[i]!;
		const user = userMap.get(rawMember.id);
		if (user) result.push(Transformers.GuildMember(client, rawMember, user, guildOverride ?? rawMember.guild_id));
	}
	return result;
}

function hydrateMembers(
	members: any[],
	resource: Members,
	guildOverride?: string,
): ReturnCache<GuildMemberStructure[]> {
	const len = members.length;
	if (!len) return [] as ReturnCache<GuildMemberStructure[]>;
	const usersResource = resource.client.cache.users;
	if (!usersResource) return [] as ReturnCache<GuildMemberStructure[]>;

	const userAdapter = usersResource.adapter;
	const userNs = usersResource.namespace;
	if (
		isDirectMemoryBulkGet(userAdapter) &&
		usersResource.bulkRaw === defaultUsersBulkRaw &&
		usesDefaultKeys(usersResource, 'hashId', Users.prototype.hashId)
	) {
		const client = resource.client;
		const result: GuildMemberStructure[] = [];
		for (let i = 0; i < len; i++) {
			const rawMember = members[i]!;
			const user = userAdapter.readEntry(userNs, bucketKeyOf(userNs, rawMember.id)) as APIUser | null | undefined;
			if (user) result.push(Transformers.GuildMember(client, rawMember, user, guildOverride ?? rawMember.guild_id));
		}
		return result as ReturnCache<GuildMemberStructure[]>;
	}

	const memberIds = new Array<string>(len);
	for (let i = 0; i < len; i++) memberIds[i] = members[i]!.id;
	return mapRead(usersResource.bulkRaw(memberIds), users =>
		joinMembersAndUsers(resource.client, members, users, guildOverride),
	);
}

export class Members extends GuildBasedResource<any, APIGuildMember> {
	namespace = 'member';

	override parse(data: any, key: string, guild_id: string) {
		const { user, ...rest } = super.parse(data, data.user?.id ?? key, guild_id);
		return rest;
	}

	override get(id: string, guild: string): ReturnCache<GuildMemberStructure | undefined> {
		// Start both reads before the gateway hook yields to this packet's cache write.
		const member = super.get(id, guild);
		if (!member) return undefined;
		const user = this.client.cache.users?.raw(id);
		return mapRead(
			member instanceof Promise || user instanceof Promise ? Promise.all([member, user]) : ([member, user] as const),
			([rawMember, rawUser]) =>
				rawMember && rawUser ? Transformers.GuildMember(this.client, rawMember, rawUser, guild) : undefined,
		);
	}

	raw(id: string, guild: string): ReturnCache<APIGuildMember | undefined> {
		return mapRead(super.get(id, guild) as Omit<APIGuildMember, 'user'> | undefined, member => {
			if (!member) return undefined;
			return mapRead(this.client.cache.users?.raw(id), user => (user ? { ...member, user } : undefined));
		}) as ReturnCache<APIGuildMember | undefined>;
	}

	override bulk(ids: string[], guild: string): ReturnCache<GuildMemberStructure[]> {
		return mapRead(super.bulk(ids, guild), members => hydrateMembers(members, this, guild));
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<Omit<APIGuildMember, 'user'>[]> {
		return super.bulk(ids, guild);
	}

	override values(guild: '*' | (string & {})): ReturnCache<GuildMemberStructure[]> {
		return mapRead(super.values(guild), hydrateMembers, this);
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
