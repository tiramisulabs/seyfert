import type { UsingClient } from '../../../commands';
import { fakePromise } from '../../../common/it/fake-promise';
import type { GatewayIntentBits } from '../../../types';
import { bucketKeyOf, namespacedKey } from '../../adapters/shared';
import type { Cache, CacheFrom, ReturnCache } from '../../index';
import {
	filterTruthy,
	isDirectMemoryBulkGet,
	isDirectMemoryGet,
	mapRead,
	nullToUndefined,
	usesDefaultKeys,
} from './read';

export class BaseResource<T = any, S = any> {
	namespace = 'base';

	constructor(
		protected cache: Cache,
		readonly client: UsingClient,
	) {}

	/** Decides whether an entry is cached. Override it in a subclass to skip entries. */
	filter(_data: S, _id: string, _from: CacheFrom): boolean {
		return true;
	}

	get adapter() {
		return this.cache.adapter;
	}

	removeIfNI(intent: keyof typeof GatewayIntentBits, id: string) {
		if (!this.cache.hasIntent(intent)) {
			return this.remove(id);
		}
		return;
	}

	setIfNI(from: CacheFrom, intent: keyof typeof GatewayIntentBits, id: string, data: S) {
		if (!this.cache.hasIntent(intent)) {
			return this.set(from, id, data);
		}
	}

	get(id: string): ReturnCache<T | undefined> {
		const adapter = this.adapter;
		const ns = this.namespace;
		if (isDirectMemoryGet(adapter) && usesDefaultKeys(this, 'hashId', BaseResource.prototype.hashId)) {
			return (adapter.readEntry(ns, bucketKeyOf(ns, id)) ?? undefined) as ReturnCache<T | undefined>;
		}
		return mapRead(adapter.get(this.hashId(id)), nullToUndefined);
	}

	bulk(ids: string[]): ReturnCache<T[]> {
		const adapter = this.adapter;
		const ns = this.namespace;
		const len = ids.length;
		if (isDirectMemoryBulkGet(adapter) && usesDefaultKeys(this, 'hashId', BaseResource.prototype.hashId)) {
			const result: T[] = [];
			for (let i = 0; i < len; i++) {
				const decoded = adapter.readEntry(ns, bucketKeyOf(ns, ids[i]!));
				if (decoded) result.push(decoded as T);
			}
			return result as ReturnCache<T[]>;
		}
		const hashed = new Array<string>(len);
		for (let i = 0; i < len; i++) hashed[i] = this.hashId(ids[i]!);
		return mapRead(adapter.bulkGet(hashed), filterTruthy);
	}

	set(from: CacheFrom, id: string, data: S) {
		if (!this.filter(data, id, from)) return;
		return this.adapter.set(this.hashId(id), data, [this.namespace, id]);
	}

	patch(from: CacheFrom, id: string, data: S) {
		if (!this.filter(data, id, from)) return;
		return this.adapter.patch(this.hashId(id), data, [this.namespace, id]);
	}

	remove(id: string) {
		return this.adapter.remove(this.hashId(id));
	}

	keys(): ReturnCache<string[]> {
		return this.adapter.keys(this.namespace) as string[];
	}

	values(): ReturnCache<T[]> {
		return this.adapter.values(this.namespace) as T[];
	}

	count(): ReturnCache<number> {
		return this.adapter.count(this.namespace) as number;
	}

	contains(id: string): ReturnCache<boolean> {
		return this.adapter.contains(this.namespace, id) as boolean;
	}

	getToRelationship() {
		return this.adapter.getToRelationship(this.namespace);
	}

	flush() {
		return fakePromise(this.adapter.keys(this.namespace)).then(keys => this.adapter.bulkRemove(keys));
	}

	hashId(id: string) {
		return namespacedKey(this.namespace, id);
	}
}
