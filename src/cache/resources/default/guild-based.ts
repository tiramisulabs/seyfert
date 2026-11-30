import type { UsingClient } from '../../../commands';
import { fakePromise } from '../../../common/it/fake-promise';
import type { GatewayIntentBits } from '../../../types';
import type { Cache, CacheFrom, ReturnCache } from '../../index';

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
		return this.adapter.get(this.hashGuildId(guild, id));
	}

	bulk(ids: string[], guild: string): ReturnCache<(T & { guild_id: string })[]> {
		return fakePromise(this.adapter.bulkGet(ids.map(id => this.hashGuildId(guild, id)))).then(x => x.filter(y => y));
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
		return fakePromise(this.adapter.getToRelationship(this.hashId(guild))).then(keys =>
			keys.map(x => this.hashGuildId(guild, x)),
		) as string[];
	}

	values(guild: '*' | (string & {})): ReturnCache<(T & { guild_id: string })[]> {
		if (guild === '*') return this.adapter.scan(this.hashGuildId(guild, '*')) as any[];
		return fakePromise(this.adapter.getToRelationship(this.hashId(guild))).then(keys =>
			this.adapter.bulkGet(keys.map(x => this.hashGuildId(guild, x))),
		) as (T & { guild_id: string })[];
	}

	count(guild: '*' | (string & {})): ReturnCache<number> {
		if (guild === '*')
			return fakePromise(this.adapter.scan(this.hashGuildId(guild, '*'), true)).then(data => data.length);
		return this.adapter.count(this.hashId(guild)) as number;
	}

	contains(id: string, guild: string): ReturnCache<boolean> {
		return this.adapter.contains(this.hashId(guild), id) as boolean;
	}

	getToRelationship(guild: string) {
		return this.adapter.getToRelationship(this.hashId(guild));
	}

	hashId(id: string) {
		return id.startsWith(`${this.namespace}.`) ? id : `${this.namespace}.${id}`;
	}

	hashGuildId(guild: string, id: string) {
		return id.startsWith(`${this.namespace}.`) ? id : `${this.namespace}.${guild}.${id}`;
	}

	flush(guild: '*' | (string & {})) {
		return fakePromise(this.keys(guild)).then(keys => this.adapter.bulkRemove(keys));
	}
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
