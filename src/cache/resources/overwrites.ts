import type { ReturnCache } from '../..';
import { PermissionsBitField } from '../../structures/extra/Permissions';
import type { APIOverwrite, OverwriteType } from '../../types';
import { bucketKeyOf } from '../adapters/shared';
import type { StructureCache } from '../structure-cache';
import { GuildRelatedResource } from './default/guild-related';
import { mapRead } from './default/read';

type ParsedOverwrite = {
	type: OverwriteType;
	id: string;
	deny: PermissionsBitField;
	allow: PermissionsBitField;
	guildId: string;
};

function mapOverwrites(rawOverwrites: (APIOverwrite & { guild_id: string })[]): ParsedOverwrite[] {
	const len = rawOverwrites.length;
	const out = new Array<ParsedOverwrite>(len);
	for (let i = 0; i < len; i++) {
		const rawOverwrite = rawOverwrites[i]!;
		out[i] = {
			allow: new PermissionsBitField(BigInt(rawOverwrite.allow)),
			deny: new PermissionsBitField(BigInt(rawOverwrite.deny)),
			id: rawOverwrite.id,
			type: rawOverwrite.type,
			guildId: rawOverwrite.guild_id,
		};
	}
	return out;
}

function buildOverwrites(rawOverwrites: (APIOverwrite & { guild_id: string })[] | undefined) {
	return rawOverwrites ? mapOverwrites(rawOverwrites) : undefined;
}

function mapOverwritesBatch(values: (APIOverwrite & { guild_id: string })[][]): ParsedOverwrite[][] {
	const len = values.length;
	const out = new Array<ParsedOverwrite[]>(len);
	for (let i = 0; i < len; i++) out[i] = mapOverwrites(values[i]!);
	return out;
}

export class Overwrites extends GuildRelatedResource<any, APIOverwrite[]> {
	namespace = 'overwrite';

	/** @internal Parsed overwrites reused until their cached entry changes; set from the client cache options. */
	structures?: StructureCache<ParsedOverwrite[]>;

	parse(data: any[], _id: string, guild_id: string) {
		const result = new Array(data.length);
		for (let i = 0; i < data.length; i++) {
			result[i] = { ...data[i], guild_id };
		}
		return result;
	}

	raw(id: string): ReturnCache<(APIOverwrite & { guild_id: string })[] | undefined> {
		return super.get(id);
	}

	override get(id: string): ReturnCache<ParsedOverwrite[] | undefined> {
		const structures = this.structures;
		const memory = structures?.source(this, 'hashId', GuildRelatedResource.prototype.hashId);
		if (memory) {
			const structure = structures!.read(memory, bucketKeyOf(this.namespace, id), buildOverwrites, undefined);
			return structure as ReturnCache<ParsedOverwrite[] | undefined>;
		}
		return mapRead(super.get(id) as (APIOverwrite & { guild_id: string })[] | undefined, buildOverwrites);
	}

	override values(guild: '*' | (string & {})): ReturnCache<ParsedOverwrite[][]> {
		return mapRead(super.values(guild) as (APIOverwrite & { guild_id: string })[][], mapOverwritesBatch);
	}

	valuesRaw(guild: string): ReturnCache<(APIOverwrite & { guild_id: string })[][]> {
		return super.values(guild);
	}

	override bulk(
		ids: string[],
	): ReturnCache<{ type: OverwriteType; id: string; deny: PermissionsBitField; allow: PermissionsBitField }[][]> {
		return mapRead(super.bulk(ids) as (APIOverwrite & { guild_id: string })[][], mapOverwritesBatch);
	}

	bulkRaw(ids: string[]): ReturnCache<(APIOverwrite & { guild_id: string })[][]> {
		return super.bulk(ids);
	}
}
