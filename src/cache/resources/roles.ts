import type { ReturnCache } from '../..';
import { type GuildRoleStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIRole } from '../../types';
import { bucketKeyOf } from '../adapters/shared';
import type { StructureCache } from '../structure-cache';
import { GuildRelatedResource } from './default/guild-related';
import { mapRead } from './default/read';

function buildRole(raw: (APIRole & { guild_id: string }) | undefined, client: UsingClient) {
	return raw ? Transformers.GuildRole(client, raw, raw.guild_id) : undefined;
}

function mapRoles(roles: (APIRole & { guild_id: string })[], client: UsingClient): GuildRoleStructure[] {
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

	/** @internal Built roles reused until their cached entry changes; set from the client cache options. */
	structures?: StructureCache<GuildRoleStructure>;

	override get(id: string): ReturnCache<GuildRoleStructure | undefined> {
		const structures = this.structures;
		const memory = structures?.source(this, 'hashId', GuildRelatedResource.prototype.hashId);
		if (memory) {
			const structure = structures!.read(memory, bucketKeyOf(this.namespace, id), buildRole, this.client);
			return structure as ReturnCache<GuildRoleStructure | undefined>;
		}
		return mapRead(super.get(id), buildRole, this.client);
	}

	raw(id: string): ReturnCache<APIRole | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<GuildRoleStructure[]> {
		return mapRead(super.bulk(ids), mapRoles, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<APIRole[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<GuildRoleStructure[]> {
		return mapRead(super.values(guild), mapRoles, this.client);
	}

	valuesRaw(guild: string): ReturnCache<APIRole[]> {
		return super.values(guild);
	}
}
