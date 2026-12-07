import type { ReturnCache } from '../..';
import { PermissionsBitField } from '../../structures/extra/Permissions';
import type { APIOverwrite, OverwriteType } from '../../types';
import { GuildRelatedResource } from './default/guild-related';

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
			allow: new PermissionsBitField(rawOverwrite.allow === '0' ? undefined : BigInt(rawOverwrite.allow)),
			deny: new PermissionsBitField(rawOverwrite.deny === '0' ? undefined : BigInt(rawOverwrite.deny)),
			id: rawOverwrite.id,
			type: rawOverwrite.type,
			guildId: rawOverwrite.guild_id,
		};
	}
	return out;
}

function mapOverwritesBatch(values: (APIOverwrite & { guild_id: string })[][]): ParsedOverwrite[][] {
	const len = values.length;
	const out = new Array<ParsedOverwrite[]>(len);
	for (let i = 0; i < len; i++) out[i] = mapOverwrites(values[i]!);
	return out;
}

export class Overwrites extends GuildRelatedResource<any, APIOverwrite[]> {
	namespace = 'overwrite';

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
		const raw = super.get(id) as
			| (APIOverwrite & { guild_id: string })[]
			| undefined
			| Promise<(APIOverwrite & { guild_id: string })[] | undefined>;
		if (raw instanceof Promise) {
			return raw.then(rawOverwrites => (rawOverwrites ? mapOverwrites(rawOverwrites) : undefined)) as never;
		}
		return (raw ? mapOverwrites(raw) : undefined) as ReturnCache<ParsedOverwrite[] | undefined>;
	}

	override values(guild: '*' | (string & {})): ReturnCache<ParsedOverwrite[][]> {
		const raw = super.values(guild) as
			| (APIOverwrite & { guild_id: string })[][]
			| Promise<(APIOverwrite & { guild_id: string })[][]>;
		if (raw instanceof Promise) {
			return raw.then(mapOverwritesBatch) as never;
		}
		return mapOverwritesBatch(raw) as ReturnCache<ParsedOverwrite[][]>;
	}

	valuesRaw(guild: string): ReturnCache<(APIOverwrite & { guild_id: string })[][]> {
		return super.values(guild);
	}

	override bulk(
		ids: string[],
	): ReturnCache<{ type: OverwriteType; id: string; deny: PermissionsBitField; allow: PermissionsBitField }[][]> {
		const raw = super.bulk(ids) as
			| (APIOverwrite & { guild_id: string })[][]
			| Promise<(APIOverwrite & { guild_id: string })[][]>;
		if (raw instanceof Promise) {
			return raw.then(mapOverwritesBatch) as never;
		}
		return mapOverwritesBatch(raw) as ReturnCache<
			{ type: OverwriteType; id: string; deny: PermissionsBitField; allow: PermissionsBitField }[][]
		>;
	}

	bulkRaw(ids: string[]): ReturnCache<(APIOverwrite & { guild_id: string })[][]> {
		return super.bulk(ids);
	}
}
