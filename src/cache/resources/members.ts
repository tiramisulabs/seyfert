import type { CacheFrom, ReturnCache } from '../..';
import { type GuildMemberStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIGuildMember, APIUser } from '../../types';
import { GuildBasedResource } from './default/guild-based';
import { isDirectMemoryBulkGet } from './default/read';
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
	resource: Members,
	members: any[],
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
		userNs.indexOf('.') === -1
	) {
		const userBucket = userAdapter.buckets.get(userNs);
		if (!userBucket) return [] as ReturnCache<GuildMemberStructure[]>;
		const options = userAdapter.options;
		const client = resource.client;
		const result: GuildMemberStructure[] = [];
		for (let i = 0; i < len; i++) {
			const rawMember = members[i]!;
			const id = rawMember.id;
			const rawUser = userBucket.get(id);
			if (rawUser !== undefined || userBucket.has(id)) {
				const user = options.decode(rawUser!) as APIUser | null | undefined;
				if (user) result.push(Transformers.GuildMember(client, rawMember, user, guildOverride ?? rawMember.guild_id));
			}
		}
		return result as ReturnCache<GuildMemberStructure[]>;
	}

	const memberIds = new Array<string>(len);
	for (let i = 0; i < len; i++) memberIds[i] = members[i]!.id;
	const rawUsers = usersResource.bulkRaw(memberIds);
	if (rawUsers instanceof Promise) {
		return rawUsers.then(users => joinMembersAndUsers(resource.client, members, users, guildOverride)) as never;
	}
	return joinMembersAndUsers(resource.client, members, rawUsers, guildOverride) as ReturnCache<GuildMemberStructure[]>;
}

export class Members extends GuildBasedResource<any, APIGuildMember> {
	namespace = 'member';

	override parse(data: any, key: string, guild_id: string) {
		const { user, ...rest } = super.parse(data, data.user?.id ?? key, guild_id);
		return rest;
	}

	override get(id: string, guild: string): ReturnCache<GuildMemberStructure | undefined> {
		const rawMember = super.get(id, guild);
		if (rawMember instanceof Promise) {
			return rawMember.then(member => {
				if (!member) return undefined;
				const rawUser = this.client.cache.users?.raw(id);
				if (rawUser instanceof Promise) {
					return rawUser.then(user => (user ? Transformers.GuildMember(this.client, member, user, guild) : undefined));
				}
				return rawUser ? Transformers.GuildMember(this.client, member, rawUser, guild) : undefined;
			}) as never;
		}
		if (!rawMember) return undefined as ReturnCache<GuildMemberStructure | undefined>;
		const rawUser = this.client.cache.users?.raw(id);
		if (rawUser instanceof Promise) {
			return rawUser.then(user =>
				user ? Transformers.GuildMember(this.client, rawMember, user, guild) : undefined,
			) as never;
		}
		return (rawUser ? Transformers.GuildMember(this.client, rawMember, rawUser, guild) : undefined) as ReturnCache<
			GuildMemberStructure | undefined
		>;
	}

	raw(id: string, guild: string): ReturnCache<APIGuildMember | undefined> {
		const rawMember = super.get(id, guild) as
			| Omit<APIGuildMember, 'user'>
			| undefined
			| Promise<Omit<APIGuildMember, 'user'> | undefined>;
		if (rawMember instanceof Promise) {
			return rawMember.then(member => {
				if (!member) return undefined;
				const rawUser = this.client.cache.users?.raw(id);
				if (rawUser instanceof Promise) {
					return rawUser.then(user => (user ? { ...member, user } : undefined));
				}
				return rawUser ? { ...member, user: rawUser } : undefined;
			}) as never;
		}
		if (!rawMember) return undefined as ReturnCache<APIGuildMember | undefined>;
		const rawUser = this.client.cache.users?.raw(id);
		if (rawUser instanceof Promise) {
			return rawUser.then(user => (user ? { ...rawMember, user } : undefined)) as never;
		}
		return (rawUser ? { ...rawMember, user: rawUser } : undefined) as ReturnCache<APIGuildMember | undefined>;
	}

	override bulk(ids: string[], guild: string): ReturnCache<GuildMemberStructure[]> {
		const rawMembers = super.bulk(ids, guild);
		if (rawMembers instanceof Promise) {
			return rawMembers.then(members => hydrateMembers(this, members, guild)) as never;
		}
		return hydrateMembers(this, rawMembers, guild);
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<Omit<APIGuildMember, 'user'>[]> {
		return super.bulk(ids, guild);
	}

	override values(guild: '*' | (string & {})): ReturnCache<GuildMemberStructure[]> {
		const rawMembers = super.values(guild);
		if (rawMembers instanceof Promise) {
			return rawMembers.then(members => hydrateMembers(this, members)) as never;
		}
		return hydrateMembers(this, rawMembers);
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
