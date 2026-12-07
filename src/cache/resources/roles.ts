import type { ReturnCache } from '../..';
import { type GuildRoleStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIRole } from '../../types';
import { GuildRelatedResource } from './default/guild-related';

function mapRoles(client: UsingClient, roles: (APIRole & { guild_id: string })[]): GuildRoleStructure[] {
	const len = roles.length;
	const out = new Array<GuildRoleStructure>(len);
	for (let i = 0; i < len; i++) {
		const rawRole = roles[i]!;
		out[i] = Transformers.GuildRole(client, rawRole, rawRole.guild_id);
	}
	return out;
}

export class Roles extends GuildRelatedResource<any, APIRole> {
	namespace = 'role';

	override get(id: string): ReturnCache<GuildRoleStructure | undefined> {
		const raw = super.get(id);
		if (raw instanceof Promise) {
			return raw.then(rawRole =>
				rawRole ? Transformers.GuildRole(this.client, rawRole, rawRole.guild_id) : undefined,
			) as never;
		}
		return (raw ? Transformers.GuildRole(this.client, raw, raw.guild_id) : undefined) as ReturnCache<
			GuildRoleStructure | undefined
		>;
	}

	raw(id: string): ReturnCache<APIRole | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<GuildRoleStructure[]> {
		const raw = super.bulk(ids);
		if (raw instanceof Promise) {
			return raw.then(roles => mapRoles(this.client, roles)) as never;
		}
		return mapRoles(this.client, raw) as ReturnCache<GuildRoleStructure[]>;
	}

	bulkRaw(ids: string[]): ReturnCache<APIRole[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<GuildRoleStructure[]> {
		const raw = super.values(guild);
		if (raw instanceof Promise) {
			return raw.then(roles => mapRoles(this.client, roles)) as never;
		}
		return mapRoles(this.client, raw) as ReturnCache<GuildRoleStructure[]>;
	}

	valuesRaw(guild: string): ReturnCache<APIRole[]> {
		return super.values(guild);
	}
}
