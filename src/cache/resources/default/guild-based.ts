import type { UsingClient } from '../../../commands';
import { fakePromise } from '../../../common/it/fake-promise';
import type { GatewayIntentBits } from '../../../types';
import { bucketKeyOf, namespacedKey } from '../../adapters/shared';
import type { Cache, CacheFrom, ReturnCache } from '../../index';
import {
	filterTruthy,
	isDirectMemoryBulkGet,
	isDirectMemoryGet,
	isDirectMemoryValues,
	mapRead,
	usesDefaultKeys,
} from './read';

export class GuildBasedResource<T = any, S = any> {
	namespace = 'base';

	constructor(
		protected cache: Cache,
		readonly client: UsingClient,
	) {}

	/** Decides whether an entry is cached. Override it in a subclass to skip entries. */
	filter(_data: S, _id: string, _guild_id: string, _from: CacheFrom): boolean {
		return true;
	}

	parse(data: any, id: string, guild_id: string) {
		if (!data.id) data.id = id;
		data.guild_id = guild_id;
		return data;
	}

	get adapter() {
		return this.cache.adapter;
	}

	removeIfNI(intent: keyof typeof GatewayIntentBits, id: string | string[], guildId: string) {
		if (!this.cache.hasIntent(intent)) {
			return this.remove(id, guildId);
		}
		return;
	}

	setIfNI(from: CacheFrom, intent: keyof typeof GatewayIntentBits, id: string, guildId: string, data: S) {
		if (!this.cache.hasIntent(intent)) {
			return this.set(from, id, guildId, data);
		}
	}

	get(id: string, guild: string): ReturnCache<(T & { guild_id: string }) | undefined> {
		const adapter = this.adapter;
		const ns = this.namespace;
		if (isDirectMemoryGet(adapter) && usesDefaultKeys(this, 'hashGuildId', GuildBasedResource.prototype.hashGuildId)) {
			return adapter.readEntry(ns, bucketKeyOf(ns, id, guild)) as ReturnCache<(T & { guild_id: string }) | undefined>;
		}
		return adapter.get(this.hashGuildId(guild, id));
	}

	bulk(ids: string[], guild: string): ReturnCache<(T & { guild_id: string })[]> {
		const adapter = this.adapter;
		const ns = this.namespace;
		const len = ids.length;
		if (
			isDirectMemoryBulkGet(adapter) &&
			usesDefaultKeys(this, 'hashGuildId', GuildBasedResource.prototype.hashGuildId)
		) {
			const result: (T & { guild_id: string })[] = [];
			for (let i = 0; i < len; i++) {
				const decoded = adapter.readEntry(ns, bucketKeyOf(ns, ids[i]!, guild));
				if (decoded) result.push(decoded as T & { guild_id: string });
			}
			return result as ReturnCache<(T & { guild_id: string })[]>;
		}
		return mapRead(adapter.bulkGet(hashGuildIds(this, guild, ids)), filterTruthy);
	}

	set(from: CacheFrom, __keys: string, guild: string, data: S): ReturnCache<void>;
	set(from: CacheFrom, __keys: [string, S][], guild: string): ReturnCache<void>;
	set(from: CacheFrom, __keys: string | [string, S][], guild: string, data?: S): ReturnCache<void> {
		return writeEntries(this, 'bulkSet', from, __keys, guild, data);
	}

	patch(from: CacheFrom, __keys: string, guild: string, data: S): ReturnCache<void>;
	patch(from: CacheFrom, __keys: [string, any][], guild: string): ReturnCache<void>;
	patch(from: CacheFrom, __keys: string | [string, any][], guild: string, data?: any): ReturnCache<void> {
		return writeEntries(this, 'bulkPatch', from, __keys, guild, data);
	}

	remove(id: string | string[], guild: string) {
		const ids = Array.isArray(id) ? id : [id];
		return this.adapter.bulkRemove(ids.map(x => this.hashGuildId(guild, x)));
	}

	keys(guild: '*' | (string & {})): ReturnCache<string[]> {
		if (guild === '*') return this.adapter.scan(this.hashGuildId(guild, '*'), true) as string[];
		return mapRead(this.adapter.getToRelationship(this.hashId(guild)), keys => hashGuildIds(this, guild, keys));
	}

	values(guild: '*' | (string & {})): ReturnCache<(T & { guild_id: string })[]> {
		if (guild === '*') return this.adapter.scan(this.hashGuildId(guild, '*')) as any[];
		const adapter = this.adapter;
		if (
			isDirectMemoryValues(adapter) &&
			usesDefaultKeys(this, 'hashGuildId', GuildBasedResource.prototype.hashGuildId)
		) {
			return adapter.values(this.hashId(guild)) as (T & { guild_id: string })[];
		}
		return mapRead(adapter.getToRelationship(this.hashId(guild)), keys =>
			adapter.bulkGet(hashGuildIds(this, guild, keys)),
		) as ReturnCache<(T & { guild_id: string })[]>;
	}

	count(guild: '*' | (string & {})): ReturnCache<number> {
		if (guild === '*') {
			return mapRead(this.adapter.scan(this.hashGuildId(guild, '*'), true), keys => keys.length);
		}
		return this.adapter.count(this.hashId(guild)) as number;
	}

	contains(id: string, guild: string): ReturnCache<boolean> {
		return this.adapter.contains(this.hashId(guild), id) as boolean;
	}

	getToRelationship(guild: string) {
		return this.adapter.getToRelationship(this.hashId(guild));
	}

	hashId(id: string) {
		return namespacedKey(this.namespace, id);
	}

	hashGuildId(guild: string, id: string) {
		return namespacedKey(this.namespace, id, guild);
	}

	flush(guild: '*' | (string & {})) {
		return fakePromise(this.keys(guild)).then(keys => this.adapter.bulkRemove(keys));
	}
}

function hashGuildIds(resource: GuildBasedResource<any, any>, guild: string, ids: string[]): string[] {
	const len = ids.length;
	const out = new Array<string>(len);
	for (let i = 0; i < len; i++) out[i] = resource.hashGuildId(guild, ids[i]!);
	return out;
}

function writeEntries(
	resource: GuildBasedResource<any, any>,
	method: 'bulkSet' | 'bulkPatch',
	from: CacheFrom,
	__keys: string | [string, any][],
	guild: string,
	data?: any,
): ReturnCache<void> {
	const keys = (Array.isArray(__keys) ? __keys : [[__keys, data]]).filter(x =>
		resource.filter(x[1], x[0] as string, guild, from),
	) as [string, any][];

	if (!keys.length) return fakePromise(undefined).then(() => {}) as void;

	const relationship = resource.hashId(guild);
	return resource.adapter[method](
		keys.map(([key, value]) => [
			resource.hashGuildId(guild, key),
			resource.parse(value, key, guild),
			[relationship, key],
		]),
	) as void;
}
