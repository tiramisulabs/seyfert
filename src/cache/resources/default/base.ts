import type { UsingClient } from '../../../commands';
import { fakePromise } from '../../../common/it/fake-promise';
import type { GatewayIntentBits } from '../../../types';
import type { Cache, CacheFrom, ReturnCache } from '../../index';
import {
	filterTruthy,
	hasNamespacePrefix,
	isDirectMemoryBulkGet,
	isDirectMemoryGet,
	nullToUndefined,
	readDirectMemory,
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
		if (isDirectMemoryGet(adapter) && ns.indexOf('.') === -1) {
			const bucketKey = hasNamespacePrefix(ns, id) ? id.slice(ns.length + 1) : id;
			const data = readDirectMemory(adapter, ns, bucketKey);
			return (data ?? undefined) as ReturnCache<T | undefined>;
		}
		const data = adapter.get(this.hashId(id));
		if (data instanceof Promise) return data.then(nullToUndefined) as never;
		return (data ?? undefined) as ReturnCache<T | undefined>;
	}

	bulk(ids: string[]): ReturnCache<T[]> {
		const adapter = this.adapter;
		const ns = this.namespace;
		const len = ids.length;
		if (isDirectMemoryBulkGet(adapter) && ns.indexOf('.') === -1) {
			const bucket = adapter.buckets.get(ns);
			if (!bucket) return [] as ReturnCache<T[]>;
			const options = adapter.options;
			const result: T[] = [];
			for (let i = 0; i < len; i++) {
				const id = ids[i]!;
				const bucketKey = hasNamespacePrefix(ns, id) ? id.slice(ns.length + 1) : id;
				const data = bucket.get(bucketKey);
				if (data !== undefined || bucket.has(bucketKey)) {
					const decoded = options.decode(data!);
					if (decoded) result.push(decoded as T);
				}
			}
			return result as ReturnCache<T[]>;
		}
		const hashed = new Array<string>(len);
		for (let i = 0; i < len; i++) hashed[i] = this.hashId(ids[i]!);
		const raw = adapter.bulkGet(hashed);
		if (raw instanceof Promise) return raw.then(filterTruthy) as never;
		return filterTruthy(raw) as ReturnCache<T[]>;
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
		const ns = this.namespace;
		return hasNamespacePrefix(ns, id) ? id : `${ns}.${id}`;
	}
}
