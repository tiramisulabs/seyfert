import { CacheFrom, type CacheListOptions } from '../../cache';
import {
	canPageInCache,
	canSearchInCache,
	compareSnowflakes,
	hasCacheQuery,
	selectCachePage,
	selectMemberSearchPage,
} from '../../cache/list-query';
import {
	type GuildMemberStructure,
	type GuildRoleStructure,
	Transformers,
	type VoiceStateStructure,
} from '../../client/transformers';
import { PermissionsBitField } from '../../structures/extra/Permissions';
import { GuildRole } from '../../structures/GuildRole';
import {
	type APIGuildMember,
	FormattingPatterns,
	type RESTGetAPIGuildMembersQuery,
	type RESTGetAPIGuildMembersSearchQuery,
	type RESTPatchAPICurrentGuildMemberJSONBody,
	type RESTPatchAPIGuildMemberJSONBody,
	type RESTPutAPIGuildMemberJSONBody,
} from '../../types';
import type { BanOptions } from '../types/options';
import type { GuildMemberResolvable } from '../types/resolvables';
import { resolveBanOptions } from './bans';
import { BaseShorter } from './base';

export class MemberShorter extends BaseShorter {
	/**
	 * Resolves a member in the guild based on the provided GuildMemberResolvable.
	 * @param guildId The ID of the guild.
	 * @param resolve The GuildMemberResolvable to resolve.
	 * @returns A Promise that resolves to the resolved member.
	 */
	async resolve(guildId: string, resolve: GuildMemberResolvable): Promise<GuildMemberStructure | undefined> {
		if (typeof resolve === 'string') {
			const match: { id?: string } | undefined = resolve.match(FormattingPatterns.User)?.groups;
			if (match?.id) {
				return this.fetch(guildId, match.id);
			}
			if (resolve.match(/\d{17,20}/)) {
				return this.fetch(guildId, resolve);
			}
			return this.search(guildId, { query: resolve, limit: 1 }).then(x => x[0]);
		}

		const id = 'id' in resolve ? resolve.id : resolve.user?.id;

		if (id) {
			return this.client.members.fetch(guildId, id);
		}

		const displayName = 'displayName' in resolve ? resolve.displayName : (resolve.nick ?? resolve.user?.username);

		return displayName ? this.search(guildId, { query: displayName, limit: 1 }).then(x => x[0]) : undefined;
	}

	/**
	 * Searches username and nickname prefixes case-insensitively in raw cache when enabled.
	 * Returns ascending ids, with a default limit of 1. Empty matches or unsupported queries use REST.
	 * @param guildId The ID of the guild.
	 * @param query The query parameters for searching members.
	 * @param options Force REST or override the client `memberSearch` policy. A boolean means force.
	 * @returns A Promise that resolves to an array of matched members.
	 */
	async search(
		guildId: string,
		query: RESTGetAPIGuildMembersSearchQuery,
		options: boolean | CacheListOptions = false,
	): Promise<GuildMemberStructure[]> {
		const { force, cacheQuery } = typeof options === 'boolean' ? { force: options } : options;
		const resource = this.client.cache.members;
		const users = this.client.cache.users;
		if (
			!force &&
			(cacheQuery ?? this.client.cache.queries.memberSearch) &&
			resource &&
			users &&
			canSearchInCache(query)
		) {
			const ids = await resource.getToRelationship(guildId);
			if (ids.length) {
				const members = await resource.bulkRaw(ids, guildId);
				const page = selectMemberSearchPage(members, await users.bulkRaw(ids), query);
				if (page.length) {
					const selected = await resource.bulk(page, guildId);
					if (selected.length === page.length) return selected.sort((a, b) => compareSnowflakes(a.id, b.id));
				}
			}
		}
		const members = await this.client.proxy.guilds(guildId).members.search.get({
			query,
		});
		await this.client.cache.members?.set(
			CacheFrom.Rest,
			members.map(x => [x.user.id, x] as [string, APIGuildMember]),
			guildId,
		);
		return members.map(m => Transformers.GuildMember(this.client, m, m.user, guildId));
	}

	/**
	 * Unbans a member from the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to unban.
	 * @param reason The reason for unbanning the member.
	 */
	unban(guildId: string, memberId: string, reason?: string) {
		return this.client.proxy.guilds(guildId).bans(memberId).delete({ reason });
	}

	/**
	 * Bans a member from the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to ban.
	 * @param options The options for banning the member.
	 */
	async ban(guildId: string, memberId: string, options?: BanOptions) {
		await this.client.proxy.guilds(guildId).bans(memberId).put(resolveBanOptions(options));
		await this.client.cache.members?.removeIfNI('GuildModeration', memberId, guildId);
	}

	/**
	 * Kicks a member from the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to kick.
	 * @param reason The reason for kicking the member.
	 */
	async kick(guildId: string, memberId: string, reason?: string) {
		await this.client.proxy.guilds(guildId).members(memberId).delete({ reason });
		await this.client.cache.members?.removeIfNI('GuildMembers', memberId, guildId);
	}

	/**
	 * Edits a member in the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to edit.
	 * @param body The data to update the member with.
	 * @param reason The reason for editing the member.
	 * @returns A Promise that resolves to the edited member.
	 */
	async edit(
		guildId: string,
		memberId: string,
		body: RESTPatchAPIGuildMemberJSONBody | RESTPatchAPICurrentGuildMemberJSONBody,
		reason?: string,
	): Promise<GuildMemberStructure> {
		const apiMemberId = memberId === this.client.botId && 'nick' in body ? '@me' : memberId;
		const member = await this.client.proxy.guilds(guildId).members(apiMemberId).patch({ body, reason });
		await this.client.cache.members?.setIfNI(CacheFrom.Rest, 'GuildMembers', memberId, guildId, member);
		return Transformers.GuildMember(this.client, member, member.user, guildId);
	}

	/**
	 * Adds a member to the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to add.
	 * @param body The request body for adding the member.
	 * @returns A Promise that resolves to the added member.
	 */
	async add(
		guildId: string,
		memberId: string,
		body: RESTPutAPIGuildMemberJSONBody,
	): Promise<GuildMemberStructure | undefined> {
		const member = await this.client.proxy.guilds(guildId).members(memberId).put({
			body,
		});

		// Thanks dapi-types, fixed
		if (!member) {
			return;
		}

		await this.client.cache.members?.setIfNI(CacheFrom.Rest, 'GuildMembers', member.user.id, guildId, member);

		return Transformers.GuildMember(this.client, member, member.user, guildId);
	}

	/**
	 * Fetches a member from the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to fetch.
	 * @param force Whether to force fetching the member from the API even if it exists in the cache.
	 * @returns A Promise that resolves to the fetched member.
	 */
	async fetch(guildId: string, memberId: string, force = false): Promise<GuildMemberStructure> {
		const member = await this.raw(guildId, memberId, force);
		return Transformers.GuildMember(this.client, member, member.user, guildId);
	}

	async raw(guildId: string, memberId: string, force = false) {
		let member: APIGuildMember | undefined;
		if (!force) {
			member = await this.client.cache.members?.raw(memberId, guildId);
			if (member) return member;
		}

		member = await this.client.proxy.guilds(guildId).members(memberId).get();
		await this.client.cache.members?.set(CacheFrom.Rest, member.user.id, guildId, member);
		return member;
	}

	/**
	 * Lists members in the guild based on the provided query.
	 * @param guildId The ID of the guild.
	 * @param query The query parameters for listing members.
	 * @param options Force a REST request, or override the client cache query policy. A boolean means force.
	 * @returns A Promise that resolves to an array of listed members.
	 */
	async list(
		guildId: string,
		query?: RESTGetAPIGuildMembersQuery,
		options: boolean | CacheListOptions = false,
	): Promise<GuildMemberStructure[]> {
		const { force, cacheQuery } = typeof options === 'boolean' ? { force: options } : options;
		const resource = this.client.cache.members;
		if (!force && resource) {
			if (!hasCacheQuery(query)) {
				const cached = await resource.values(guildId);
				if (cached.length) return cached;
			} else if ((cacheQuery ?? this.client.cache.queries.members) && canPageInCache(query, 1000)) {
				const ids = await resource.getToRelationship(guildId);
				if (ids.length) {
					const page = selectCachePage(ids, query, query.limit ?? 1);
					const members = await resource.bulk(page, guildId);
					// An id that does not resolve is a hole in the cache, so Discord answers this page instead.
					if (members.length === page.length) return members.sort((a, b) => compareSnowflakes(a.id, b.id));
				}
			}
		}

		const members = await this.client.proxy.guilds(guildId).members.get({
			query,
		});
		await this.client.cache.members?.set(
			CacheFrom.Rest,
			members.map(x => [x.user.id, x]) as [string, APIGuildMember][],
			guildId,
		);
		return members.map(m => Transformers.GuildMember(this.client, m, m.user, guildId));
	}

	/**
	 * Adds a role to a guild member.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to add the role to.
	 * @param id The ID of the role to add.
	 * @param reason The reason for adding the role.
	 */
	addRole(guildId: string, memberId: string, id: string, reason?: string) {
		return this.client.proxy.guilds(guildId).members(memberId).roles(id).put({ reason });
	}
	/**
	 * Removes a role from a guild member.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to remove the role from.
	 * @param id The ID of the role to remove.
	 * @param reason The reason for removing the role.
	 */
	removeRole(guildId: string, memberId: string, id: string, reason?: string) {
		return this.client.proxy.guilds(guildId).members(memberId).roles(id).delete({ reason });
	}

	async listRoles(guildId: string, memberId: string, force = false): Promise<GuildRoleStructure[]> {
		// Only the Guilds intent keeps the role cache complete; a partial one would drop roles such as @everyone.
		if (!force && this.client.cache.hasRolesIntent) {
			const member = await this.client.cache.members?.get(memberId, guildId);
			if (member) {
				const roles = (await this.client.cache.roles?.bulk([...member.roles.keys])) ?? [];
				if (roles.length) return roles;
			}
		}

		const member = await this.client.members.fetch(guildId, memberId, force);
		const allRoles = await this.client.roles.list(guildId, force);
		const rolesId = member.roles.keys.concat(guildId);
		return allRoles.filter(role => rolesId.includes(role.id));
	}

	async sortRoles(guildId: string, memberId: string, force = false): Promise<GuildRoleStructure[]> {
		const roles = await this.listRoles(guildId, memberId, force);
		return roles.sort((a, b) => GuildRole.comparePositions(b, a));
	}

	async permissions(guildId: string, memberId: string, force = false) {
		const roles = await this.listRoles(guildId, memberId, force);

		return new PermissionsBitField(roles.map(x => BigInt(x.permissions.bits)));
	}

	/**
	 * Fetches a member's guild permissions as computed by Discord from their roles and `@everyone`.
	 * Unlike {@link permissions} and `GuildMember#fetchPermissions`, which compute permissions from the member's
	 * roles, this always makes a request and returns Discord's own result.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member.
	 * @returns A Promise that resolves to the member's guild permissions.
	 */
	async fetchPermissions(guildId: string, memberId: string): Promise<PermissionsBitField> {
		const { permissions } = await this.client.proxy.guilds(guildId).permissions.member(memberId).get();
		return new PermissionsBitField(BigInt(permissions));
	}

	/**
	 * Gets a member's cached presence in a guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member.
	 */
	presence(guildId: string, memberId: string) {
		return this.client.cache.presences?.get(memberId, guildId);
	}

	async voice(guildId: string, memberId: (string & {}) | '@me', force = false): Promise<VoiceStateStructure> {
		if (!force) {
			const state = await this.client.cache.voiceStates?.get(memberId, guildId);
			if (state) return state;
		}

		const state = await this.client.proxy.guilds(guildId)['voice-states'](memberId).get();
		await this.client.cache.voiceStates?.set(CacheFrom.Rest, memberId, guildId, state);
		return Transformers.VoiceState(this.client, state);
	}

	/**
	 * Timeouts a member from the guild.
	 * @param guildId The ID of the guild.
	 * @param memberId The ID of the member to timeout.
	 * @param time The time in milliseconds to timeout the member for.
	 * @param reason The reason for the timeout.
	 */
	timeout(guildId: string, memberId: string, time: number | null, reason?: string): Promise<GuildMemberStructure> {
		return this.edit(
			guildId,
			memberId,
			{
				communication_disabled_until: time === null ? null : new Date(Date.now() + time).toISOString(),
			},
			reason,
		);
	}

	/**
	 * Checks if a member has a timeout.
	 * @param member The member to check.
	 * @returns The time left until the timeout expires, in milliseconds, or false if the member does not have a timeout.
	 */
	hasTimeout(member: Exclude<GuildMemberResolvable, string>): false | number {
		// @ts-expect-error
		const timeout = member.communication_disabled_until ?? member.communicationDisabledUntil;

		if (!timeout) return false;

		const parsed = Date.parse(timeout);
		const now = Date.now();
		if (parsed > now) return parsed - now;
		return false;
	}
}
