import type { UsingClient } from '../../../commands';
import { fakePromise } from '../../../common/it/fake-promise';
import type { GatewayIntentBits } from '../../../types';
import type { Cache, CacheFrom, ReturnCache } from '../../index';
import {
	filterTruthy,
	hasNamespacePrefix,
	isDirectMemoryBulkGet,
	isDirectMemoryGet,
	isDirectMemoryValues,
	readDirectMemory,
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
		if (isDirectMemoryGet(adapter) && ns.indexOf('.') === -1) {
			const bucketKey = hasNamespacePrefix(ns, id) ? id.slice(ns.length + 1) : `${guild}.${id}`;
			return readDirectMemory(adapter, ns, bucketKey);
		}
		return adapter.get(this.hashGuildId(guild, id));
	}

	bulk(ids: string[], guild: string): ReturnCache<(T & { guild_id: string })[]> {
		const adapter = this.adapter;
		const ns = this.namespace;
		const len = ids.length;
		if (isDirectMemoryBulkGet(adapter) && ns.indexOf('.') === -1) {
			const bucket = adapter.buckets.get(ns);
			if (!bucket) return [] as ReturnCache<(T & { guild_id: string })[]>;
			const options = adapter.options;
			const result: (T & { guild_id: string })[] = [];
			for (let i = 0; i < len; i++) {
				const id = ids[i]!;
				const bucketKey = hasNamespacePrefix(ns, id) ? id.slice(ns.length + 1) : `${guild}.${id}`;
				const data = bucket.get(bucketKey);
				if (data !== undefined || bucket.has(bucketKey)) {
					const decoded = options.decode(data!);
					if (decoded) result.push(decoded as T & { guild_id: string });
				}
			}
			return result as ReturnCache<(T & { guild_id: string })[]>;
		}
		const hashed = hashGuildIds(this, guild, ids);
		const raw = adapter.bulkGet(hashed);
		if (raw instanceof Promise) return raw.then(filterTruthy) as never;
		return filterTruthy(raw) as ReturnCache<(T & { guild_id: string })[]>;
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
		const rel = this.adapter.getToRelationship(this.hashId(guild));
		if (rel instanceof Promise) return rel.then(keys => hashGuildIds(this, guild, keys)) as never;
		return hashGuildIds(this, guild, rel) as ReturnCache<string[]>;
	}

	values(guild: '*' | (string & {})): ReturnCache<(T & { guild_id: string })[]> {
		if (guild === '*') return this.adapter.scan(this.hashGuildId(guild, '*')) as any[];
		const adapter = this.adapter;
		if (isDirectMemoryValues(adapter)) {
			return adapter.values(this.hashId(guild)) as (T & { guild_id: string })[];
		}
		const rel = adapter.getToRelationship(this.hashId(guild));
		if (rel instanceof Promise) {
			return rel.then(keys => adapter.bulkGet(hashGuildIds(this, guild, keys))) as never;
		}
		return adapter.bulkGet(hashGuildIds(this, guild, rel)) as ReturnCache<(T & { guild_id: string })[]>;
	}

	count(guild: '*' | (string & {})): ReturnCache<number> {
		if (guild === '*') {
			const keys = this.adapter.scan(this.hashGuildId(guild, '*'), true);
			if (keys instanceof Promise) return keys.then(data => data.length) as never;
			return keys.length as ReturnCache<number>;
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
		const ns = this.namespace;
		return hasNamespacePrefix(ns, id) ? id : `${ns}.${id}`;
	}

	hashGuildId(guild: string, id: string) {
		const ns = this.namespace;
		return hasNamespacePrefix(ns, id) ? id : `${ns}.${guild}.${id}`;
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
