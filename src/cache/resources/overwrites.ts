import type { CacheFrom, ReturnCache } from '../..';
import { fakePromise } from '../../common/it/fake-promise';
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

	override set(from: CacheFrom, __keys: string, guild: string, data: APIOverwrite[]): ReturnCache<void>;
	override set(from: CacheFrom, __keys: [string, APIOverwrite[]][], guild: string): ReturnCache<void>;
	override set(
		from: CacheFrom,
		__keys: string | [string, APIOverwrite[]][],
		guild: string,
		data?: APIOverwrite[],
	): ReturnCache<void> {
		return this._write('set', from, __keys, guild, data);
	}

	override patch(from: CacheFrom, __keys: string, guild: string, data?: any): ReturnCache<void>;
	override patch(from: CacheFrom, __keys: [string, any][], guild: string): ReturnCache<void>;
	override patch(from: CacheFrom, __keys: string | [string, any][], guild: string, data?: any): ReturnCache<void> {
		return this._write('patch', from, __keys, guild, data);
	}

	private _write(
		method: 'set' | 'patch',
		from: CacheFrom,
		__keys: string | [string, APIOverwrite[]][],
		guild: string,
		data?: APIOverwrite[],
	): ReturnCache<void> {
		if (!Array.isArray(__keys)) {
			const value = data ?? [];
			if (!value.length) {
				if (!this.filter(value, __keys, guild, from)) return fakePromise(undefined).then(() => {}) as ReturnCache<void>;
				return this.remove(__keys, guild) as ReturnCache<void>;
			}
			return method === 'set' ? super.set(from, __keys, guild, value) : super.patch(from, __keys, guild, value);
		}

		const latest = new Map<string, APIOverwrite[]>();
		for (let i = 0; i < __keys.length; i++) {
			const [key, value] = __keys[i]!;
			if (!this.filter(value, key, guild, from)) continue;
			latest.set(key, value);
		}

		const nonEmpty: [string, APIOverwrite[]][] = [];
		const emptyIds: string[] = [];
		for (const [key, value] of latest) {
			if (value.length) nonEmpty.push([key, value]);
			else emptyIds.push(key);
		}

		if (!nonEmpty.length) {
			if (!emptyIds.length) return fakePromise(undefined).then(() => {}) as ReturnCache<void>;
			return this.remove(emptyIds, guild) as ReturnCache<void>;
		}

		const written = method === 'set' ? super.set(from, nonEmpty, guild) : super.patch(from, nonEmpty, guild);
		if (!emptyIds.length) return written;
		return fakePromise(written).then(() => this.remove(emptyIds, guild)) as ReturnCache<void>;
	}
}
