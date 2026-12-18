import { type CacheResourceLayout, getCacheResourceLayout, prepareIncrement } from './shared';
import type { Adapter, AdapterEntry, AdapterIncrementOptions, AdapterRelationship } from './types';

const RELATIONSHIP_SET_THRESHOLD = 128;

export interface MemoryAdapterOptions<T> {
	encode(data: any): T;
	decode(data: T): unknown;
}

function inferScope(layout: CacheResourceLayout, encoded: unknown): string | undefined {
	if (layout === 'guild-indexed') {
		if (Array.isArray(encoded)) {
			const first = encoded[0];
			return first && typeof first === 'object' && typeof first.guild_id === 'string' ? first.guild_id : undefined;
		}
		if (encoded && typeof encoded === 'object') {
			const guildId = (encoded as { guild_id?: unknown }).guild_id;
			return typeof guildId === 'string' ? guildId : undefined;
		}
		return undefined;
	}
	if (layout === 'message') {
		if (encoded && typeof encoded === 'object' && !Array.isArray(encoded)) {
			const channelId = (encoded as { channel_id?: unknown }).channel_id;
			return typeof channelId === 'string' ? channelId : undefined;
		}
		return undefined;
	}
	return undefined;
}

function matchesScopedKey(bucketKey: string, scope: string, id: string): boolean {
	return (
		scope.length > 0 &&
		bucketKey.length === scope.length + 1 + id.length &&
		bucketKey.startsWith(scope) &&
		bucketKey.charCodeAt(scope.length) === 46 &&
		bucketKey.endsWith(id)
	);
}

function scanBucket<T>(
	resource: string,
	bucket: Map<string, T>,
	sq: string[],
	keys: boolean,
	options: MemoryAdapterOptions<T>,
	values: (string | unknown)[],
) {
	const sqLen = sq.length;
	if (sqLen === 2) {
		const target = sq[1];
		const wildcard = target === '*';
		for (const [bucketKey, value] of bucket) {
			if (bucketKey.length === 0 || bucketKey.indexOf('.') !== -1) continue;
			if (wildcard || bucketKey === target) values.push(keys ? `${resource}.${bucketKey}` : options.decode(value));
		}
		return;
	}
	if (sqLen === 3) {
		const seg1Target = sq[1];
		const seg2Target = sq[2];
		const seg1Wildcard = seg1Target === '*';
		const seg2Wildcard = seg2Target === '*';
		for (const [bucketKey, value] of bucket) {
			const subDot = bucketKey.indexOf('.');
			if (subDot <= 0 || subDot + 1 >= bucketKey.length || bucketKey.indexOf('.', subDot + 1) !== -1) continue;
			if (
				(seg1Wildcard || (subDot === seg1Target.length && bucketKey.startsWith(seg1Target))) &&
				(seg2Wildcard || (bucketKey.length - subDot - 1 === seg2Target.length && bucketKey.endsWith(seg2Target)))
			) {
				values.push(keys ? `${resource}.${bucketKey}` : options.decode(value));
			}
		}
		return;
	}
	for (const [bucketKey, value] of bucket) {
		const fullKey = `${resource}.${bucketKey}`;
		const keySplit = fullKey.split('.');
		if (
			keySplit.length === sqLen &&
			keySplit.every((segment, index) => (sq[index] === '*' ? !!segment : sq[index] === segment))
		) {
			values.push(keys ? fullKey : options.decode(value));
		}
	}
}

type StructureMapRef = { deref(): Map<string, unknown> | undefined };

// Runtimes without WeakRef (such as Workers with an older compatibility date) keep watched maps strongly.
function structureMapRef(entries: Map<string, unknown>): StructureMapRef {
	return typeof WeakRef === 'function' ? new WeakRef(entries) : { deref: () => entries };
}

export class MemoryAdapter<T> implements Adapter {
	isAsync = false;

	readonly buckets = new Map<string, Map<string, T>>();
	readonly relationships = new Map<string, Map<string, string[] | Set<string>>>();
	private readonly reverseScope = new Map<string, AdapterRelationship>();
	private relKeyOverrides?: Map<string, string>;
	private structureMaps?: Map<string, StructureMapRef[]>;

	constructor(
		public options: MemoryAdapterOptions<T> = {
			encode(data) {
				return data;
			},
			decode(data) {
				return data;
			},
		},
	) {}

	start() {
		//
	}

	scan(query: string, keys?: false): any[];
	scan(query: string, keys: true): string[];
	scan(query: string, keys = false) {
		const values: (string | unknown)[] = [];
		const sq = query.split('.');
		if (sq.length < 2) return values;
		const first = sq[0];
		if (first === '*') {
			for (const [resource, bucket] of this.buckets) {
				scanBucket(resource, bucket, sq, keys, this.options, values);
			}
		} else {
			const bucket = this.buckets.get(first);
			if (bucket) scanBucket(first, bucket, sq, keys, this.options, values);
		}
		return values;
	}

	bulkGet(keys: string[]) {
		const result: unknown[] = [];
		for (let i = 0; i < keys.length; i++) {
			const key = keys[i];
			const dot = key.indexOf('.');
			if (dot === -1) continue;
			const bucket = this.buckets.get(key.slice(0, dot));
			if (!bucket) continue;
			const bucketKey = key.slice(dot + 1);
			const data = bucket.get(bucketKey);
			if (data !== undefined || bucket.has(bucketKey)) result.push(this.options.decode(data!));
		}
		return result;
	}

	get(key: string) {
		const dot = key.indexOf('.');
		if (dot === -1) return null;
		return this.readEntry(key.slice(0, dot), key.slice(dot + 1));
	}

	/**
	 * Reads one entry by resource and bucket key, so resources can skip building and splitting a composite key.
	 * @internal
	 */
	readEntry(resource: string, bucketKey: string): unknown {
		const bucket = this.buckets.get(resource);
		if (!bucket) return null;
		const data = bucket.get(bucketKey);
		if (data === undefined && !bucket.has(bucketKey)) return null;
		return this.options.decode(data!);
	}

	/**
	 * Registers a map of structures built from this resource's entries, keyed by bucket key. Every write, increment, or
	 * removal of an entry deletes its key from the map, and a flush or whole-resource removal clears it. Maps are held
	 * weakly where `WeakRef` exists, so a cache dropped without unwatching does not stay alive through a shared adapter.
	 * @internal
	 */
	watchStructures(resource: string, entries: Map<string, unknown>) {
		const maps = (this.structureMaps ??= new Map<string, StructureMapRef[]>());
		const watching = maps.get(resource);
		if (!watching) maps.set(resource, [structureMapRef(entries)]);
		else if (watching.findIndex(ref => ref.deref() === entries) === -1) watching.push(structureMapRef(entries));
	}

	/** @internal */
	unwatchStructures(resource: string, entries: Map<string, unknown>) {
		const watching = this.structureMaps?.get(resource);
		if (!watching) return;
		const idx = watching.findIndex(ref => ref.deref() === entries);
		if (idx === -1) return;
		if (watching.length === 1) this.structureMaps!.delete(resource);
		else watching.splice(idx, 1);
	}

	private _dropStructure(resource: string, bucketKey: string) {
		const watching = this.structureMaps?.get(resource);
		if (!watching) return;
		for (let i = watching.length - 1; i >= 0; i--) {
			const entries = watching[i].deref();
			if (entries) entries.delete(bucketKey);
			else this._pruneStructures(resource, watching, i);
		}
	}

	private _dropStructures(resource: string) {
		const watching = this.structureMaps?.get(resource);
		if (!watching) return;
		for (let i = watching.length - 1; i >= 0; i--) {
			const entries = watching[i].deref();
			if (entries) entries.clear();
			else this._pruneStructures(resource, watching, i);
		}
	}

	private _pruneStructures(resource: string, watching: StructureMapRef[], index: number) {
		if (watching.length === 1) this.structureMaps!.delete(resource);
		else watching.splice(index, 1);
	}

	private _addRelationshipId(resource: string, scope: string, relId: string, checkDuplicate: boolean) {
		let resourceRels = this.relationships.get(resource);
		if (!resourceRels) {
			resourceRels = new Map();
			this.relationships.set(resource, resourceRels);
		}
		const relList = resourceRels.get(scope);
		if (!relList) {
			resourceRels.set(scope, [relId]);
			return;
		}
		if (Array.isArray(relList)) {
			if (checkDuplicate && relList.includes(relId)) return;
			if (relList.length >= RELATIONSHIP_SET_THRESHOLD) {
				const set = new Set(relList);
				set.add(relId);
				resourceRels.set(scope, set);
			} else {
				relList.push(relId);
			}
		} else {
			relList.add(relId);
		}
	}

	private _removeRelationshipId(resource: string, scope: string, relId: string): boolean {
		const resourceRels = this.relationships.get(resource);
		if (!resourceRels) return false;
		const relList = resourceRels.get(scope);
		if (!relList) return false;
		if (Array.isArray(relList)) {
			const idx = relList.indexOf(relId);
			if (idx === -1) return false;
			if (relList.length === 1) {
				resourceRels.delete(scope);
				if (resourceRels.size === 0) this.relationships.delete(resource);
			} else {
				const last = relList.pop()!;
				if (idx < relList.length) relList[idx] = last;
			}
			return true;
		}
		if (!relList.delete(relId)) return false;
		if (relList.size === 0) {
			resourceRels.delete(scope);
			if (resourceRels.size === 0) this.relationships.delete(resource);
		}
		return true;
	}

	private _resolveBucketKey(
		resource: string,
		layout: CacheResourceLayout,
		scope: string,
		relId: string,
		bucket: Map<string, T>,
	) {
		if (this.relKeyOverrides?.size) {
			const override = this.relKeyOverrides.get(`${resource}\0${scope}\0${relId}`);
			if (override !== undefined) return override;
		}
		if (layout === 'guild-keyed') return `${scope}.${relId}`;
		if (layout === 'custom' && scope.length > 0) {
			const scoped = `${scope}.${relId}`;
			return bucket.has(scoped) ? scoped : relId;
		}
		return relId;
	}

	private _isStandardRoot(layout: CacheResourceLayout, scope: string, bucketKey: string, relId: string) {
		return layout === 'root' && scope.length === 0 && relId === bucketKey;
	}

	private _matchesExpectedKey(layout: CacheResourceLayout, scope: string, bucketKey: string, relId: string) {
		if (layout === 'guild-keyed') return matchesScopedKey(bucketKey, scope, relId);
		if (layout === 'custom') return bucketKey === relId || matchesScopedKey(bucketKey, scope, relId);
		return bucketKey === relId;
	}

	private _canInferScope(layout: CacheResourceLayout, scope: string, bucketKey: string, relId: string, encoded: T) {
		if (layout === 'guild-keyed') return matchesScopedKey(bucketKey, scope, relId);
		if (layout === 'guild-indexed' || layout === 'message') {
			return bucketKey === relId && scope.length > 0 && inferScope(layout, encoded) === scope;
		}
		return false;
	}

	/** @internal Writes an entry directly without building composite lookup or relationship strings. */
	writeEntry(resource: string, bucketKey: string, value: any, scope: string, relId: string, patch: boolean) {
		const existingBucket = this.buckets.get(resource);
		const existed = existingBucket?.has(bucketKey) ?? false;
		const oldRaw = existed ? existingBucket!.get(bucketKey)! : undefined;

		let data: any;
		if (patch && !Array.isArray(value)) {
			data = existed ? { ...(this.options.decode(oldRaw!) as any), ...value } : value;
		} else {
			data = value;
		}

		const encoded = this.options.encode(data);

		let bucket = existingBucket;
		if (!bucket) {
			bucket = new Map();
			this.buckets.set(resource, bucket);
		}
		bucket.set(bucketKey, encoded);
		if (this.structureMaps) this._dropStructure(resource, bucketKey);

		const layout = getCacheResourceLayout(resource);
		const standardRoot = this._isStandardRoot(layout, scope, bucketKey, relId);

		if (standardRoot) {
			if (existed && this.reverseScope.size > 0) {
				const fullKey = `${resource}.${bucketKey}`;
				const prevRel = this.reverseScope.get(fullKey);
				if (prevRel) {
					const prevTo = prevRel[0];
					const prevDot = prevTo.indexOf('.');
					const prevScope = prevDot === -1 ? '' : prevTo.slice(prevDot + 1);
					this._removeRelationshipId(resource, prevScope, prevRel[1]);
					this.relKeyOverrides?.delete(`${resource}\0${prevScope}\0${prevRel[1]}`);
					this.reverseScope.delete(fullKey);
				}
			}
			// If this root resource already tracks explicit relationships, include standard entries too.
			if (this.relationships.has(resource)) {
				this._addRelationshipId(resource, '', relId, true);
			}
			return;
		}

		// When a root resource transitions to explicit relationships, backfill existing standard entries.
		if (layout === 'root' && !this.relationships.has(resource) && bucket.size > 1) {
			for (const existingKey of bucket.keys()) {
				if (existingKey !== bucketKey) this._addRelationshipId(resource, '', existingKey, false);
			}
		}

		const matchesExpected = this._matchesExpectedKey(layout, scope, bucketKey, relId);
		const canInfer = this._canInferScope(layout, scope, bucketKey, relId, encoded);

		if (!existed) {
			this._addRelationshipId(resource, scope, relId, !matchesExpected);
			if (!canInfer) {
				this.reverseScope.set(`${resource}.${bucketKey}`, [scope ? `${resource}.${scope}` : resource, relId]);
			}
			if (!matchesExpected) {
				(this.relKeyOverrides ??= new Map()).set(`${resource}\0${scope}\0${relId}`, bucketKey);
			}
			return;
		}

		let prevScope: string | undefined;
		let prevRelId = bucketKey;
		let fullKey: string | undefined;
		if (this.reverseScope.size > 0) {
			fullKey = `${resource}.${bucketKey}`;
			const prevRel = this.reverseScope.get(fullKey);
			if (prevRel) {
				const prevTo = prevRel[0];
				const prevDot = prevTo.indexOf('.');
				prevScope = prevDot === -1 ? '' : prevTo.slice(prevDot + 1);
				prevRelId = prevRel[1];
			}
		}
		if (prevScope === undefined) {
			if (layout === 'root') {
				prevScope = '';
			} else if (layout === 'guild-keyed') {
				const subDot = bucketKey.indexOf('.');
				prevScope = subDot === -1 ? '' : bucketKey.slice(0, subDot);
				prevRelId = subDot === -1 ? bucketKey : bucketKey.slice(subDot + 1);
			} else {
				prevScope = inferScope(layout, oldRaw);
			}
		}

		if (prevScope !== scope || prevRelId !== relId) {
			if (prevScope !== undefined) {
				this._removeRelationshipId(resource, prevScope, prevRelId);
				this.relKeyOverrides?.delete(`${resource}\0${prevScope}\0${prevRelId}`);
			}
			this._addRelationshipId(resource, scope, relId, true);
		}

		if (!canInfer) {
			this.reverseScope.set(fullKey ?? `${resource}.${bucketKey}`, [scope ? `${resource}.${scope}` : resource, relId]);
		} else if (this.reverseScope.size > 0) {
			this.reverseScope.delete(fullKey ?? `${resource}.${bucketKey}`);
		}

		if (!matchesExpected) {
			(this.relKeyOverrides ??= new Map()).set(`${resource}\0${scope}\0${relId}`, bucketKey);
		} else if (this.relKeyOverrides?.size) {
			this.relKeyOverrides.delete(`${resource}\0${scope}\0${relId}`);
		}
	}

	private _set(key: string, value: any, relationship: AdapterRelationship, patch: boolean) {
		const dot = key.indexOf('.');
		if (dot === -1) return;
		const resource = key.slice(0, dot);
		const bucketKey = key.slice(dot + 1);
		const to = relationship[0];
		const toDot = to.indexOf('.');
		const scope = toDot === -1 ? '' : to.slice(toDot + 1);
		this.writeEntry(resource, bucketKey, value, scope, relationship[1], patch);
	}

	set(key: string, value: any, relationship: AdapterRelationship) {
		this._set(key, value, relationship, false);
	}

	bulkSet(entries: AdapterEntry[]) {
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			this._set(entry[0], entry[1], entry[2], false);
		}
	}

	patch(key: string, value: any, relationship: AdapterRelationship) {
		this._set(key, value, relationship, true);
	}

	bulkPatch(entries: AdapterEntry[]) {
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			this._set(entry[0], entry[1], entry[2], true);
		}
	}

	/** Atomically updates an existing numeric field using this adapter's configured codec. */
	increment(key: string, field: string, delta: number, options?: AdapterIncrementOptions): number | undefined {
		const dot = key.indexOf('.');
		const bucket = dot === -1 ? undefined : this.buckets.get(key.slice(0, dot));
		const bucketKey = dot === -1 ? '' : key.slice(dot + 1);
		const data = bucket?.has(bucketKey) ? this.options.decode(bucket.get(bucketKey)!) : undefined;
		const update = prepareIncrement(data, field, delta, options);
		if (!update) return;
		const encoded = this.options.encode(update.data);
		bucket!.set(bucketKey, encoded);
		if (this.structureMaps) this._dropStructure(key.slice(0, dot), bucketKey);
		return update.value;
	}

	values(to: string) {
		const dot = to.indexOf('.');
		const resource = dot === -1 ? to : to.slice(0, dot);
		const bucket = this.buckets.get(resource);
		if (!bucket) return [];
		const layout = getCacheResourceLayout(resource);
		if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
			const values: any[] = [];
			for (const value of bucket.values()) values.push(this.options.decode(value));
			return values;
		}
		const scope = dot === -1 ? '' : to.slice(dot + 1);
		const relList = this.relationships.get(resource)?.get(scope);
		if (!relList) return [];
		const values: any[] = [];
		for (const relId of relList) {
			const bucketKey = this._resolveBucketKey(resource, layout, scope, relId, bucket);
			const data = bucket.get(bucketKey);
			if (data !== undefined || bucket.has(bucketKey)) values.push(this.options.decode(data!));
		}
		return values;
	}

	keys(to: string) {
		const dot = to.indexOf('.');
		const resource = dot === -1 ? to : to.slice(0, dot);
		const bucket = this.buckets.get(resource);
		if (!bucket) return [];
		const layout = getCacheResourceLayout(resource);
		if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
			const keys: string[] = [];
			for (const bucketKey of bucket.keys()) keys.push(`${resource}.${bucketKey}`);
			return keys;
		}
		const scope = dot === -1 ? '' : to.slice(dot + 1);
		const relList = this.relationships.get(resource)?.get(scope);
		if (!relList) return [];
		const keys: string[] = [];
		for (const relId of relList) {
			const bucketKey = this._resolveBucketKey(resource, layout, scope, relId, bucket);
			keys.push(`${resource}.${bucketKey}`);
		}
		return keys;
	}

	count(to: string) {
		const dot = to.indexOf('.');
		const resource = dot === -1 ? to : to.slice(0, dot);
		const layout = getCacheResourceLayout(resource);
		if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
			return this.buckets.get(resource)?.size ?? 0;
		}
		const scope = dot === -1 ? '' : to.slice(dot + 1);
		const relList = this.relationships.get(resource)?.get(scope);
		if (!relList) return 0;
		return Array.isArray(relList) ? relList.length : relList.size;
	}

	bulkRemove(keys: string[]) {
		for (let i = 0; i < keys.length; i++) this.remove(keys[i]);
	}

	remove(key: string) {
		const dot = key.indexOf('.');
		if (dot === -1) return;
		const resource = key.slice(0, dot);
		const bucket = this.buckets.get(resource);
		if (!bucket) return;
		const bucketKey = key.slice(dot + 1);
		if (!bucket.has(bucketKey)) return;
		const raw = bucket.get(bucketKey)!;
		bucket.delete(bucketKey);
		if (bucket.size === 0) this.buckets.delete(resource);
		if (this.structureMaps) this._dropStructure(resource, bucketKey);

		if (this.reverseScope.size > 0) {
			const reversed = this.reverseScope.get(key);
			if (reversed) {
				this.reverseScope.delete(key);
				const to = reversed[0];
				const toDot = to.indexOf('.');
				const scope = toDot === -1 ? '' : to.slice(toDot + 1);
				this._removeRelationshipId(resource, scope, reversed[1]);
				this.relKeyOverrides?.delete(`${resource}\0${scope}\0${reversed[1]}`);
				return;
			}
		}

		const layout = getCacheResourceLayout(resource);
		if (layout === 'root') {
			if (this.relationships.has(resource)) this._removeRelationshipId(resource, '', bucketKey);
			return;
		}
		if (layout === 'guild-keyed') {
			const subDot = bucketKey.indexOf('.');
			if (subDot !== -1) {
				this._removeRelationshipId(resource, bucketKey.slice(0, subDot), bucketKey.slice(subDot + 1));
			}
			return;
		}
		const scope = inferScope(layout, raw);
		if (scope !== undefined) this._removeRelationshipId(resource, scope, bucketKey);
	}

	flush(): void {
		this.buckets.clear();
		if (this.structureMaps) for (const resource of this.structureMaps.keys()) this._dropStructures(resource);
		this.relationships.clear();
		this.reverseScope.clear();
		this.relKeyOverrides?.clear();
	}

	contains(to: string, id: string): boolean {
		const dot = to.indexOf('.');
		const resource = dot === -1 ? to : to.slice(0, dot);
		const layout = getCacheResourceLayout(resource);
		if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
			return this.buckets.get(resource)?.has(id) ?? false;
		}
		const scope = dot === -1 ? '' : to.slice(dot + 1);
		const relList = this.relationships.get(resource)?.get(scope);
		if (!relList) return false;
		return Array.isArray(relList) ? relList.includes(id) : relList.has(id);
	}

	getToRelationship(to: string): string[] {
		const dot = to.indexOf('.');
		const resource = dot === -1 ? to : to.slice(0, dot);
		const layout = getCacheResourceLayout(resource);
		if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
			const bucket = this.buckets.get(resource);
			return bucket ? [...bucket.keys()] : [];
		}
		const scope = dot === -1 ? '' : to.slice(dot + 1);
		const relList = this.relationships.get(resource)?.get(scope);
		if (!relList) return [];
		return Array.isArray(relList) ? relList.slice() : [...relList];
	}

	removeToRelationship(to: string, keys: string | string[]) {
		const dot = to.indexOf('.');
		const resource = dot === -1 ? to : to.slice(0, dot);
		const bucket = this.buckets.get(resource);
		if (!bucket) return;
		const ids = Array.isArray(keys) ? keys : [keys];
		const layout = getCacheResourceLayout(resource);
		if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
			for (let i = 0; i < ids.length; i++) {
				const id = ids[i];
				if (!bucket.delete(id)) continue;
				if (this.reverseScope.size > 0) this.reverseScope.delete(`${resource}.${id}`);
				if (this.structureMaps) this._dropStructure(resource, id);
			}
			if (bucket.size === 0) this.buckets.delete(resource);
			return;
		}
		const scope = dot === -1 ? '' : to.slice(dot + 1);
		for (let i = 0; i < ids.length; i++) {
			const relId = ids[i];
			if (!this._removeRelationshipId(resource, scope, relId)) continue;
			const bucketKey = this._resolveBucketKey(resource, layout, scope, relId, bucket);
			bucket.delete(bucketKey);
			if (this.reverseScope.size > 0) this.reverseScope.delete(`${resource}.${bucketKey}`);
			this.relKeyOverrides?.delete(`${resource}\0${scope}\0${relId}`);
			if (this.structureMaps) this._dropStructure(resource, bucketKey);
		}
		if (bucket.size === 0) this.buckets.delete(resource);
	}

	removeRelationship(to: string | string[]) {
		const targets = Array.isArray(to) ? to : [to];
		for (let i = 0; i < targets.length; i++) {
			const relationship = targets[i];
			const dot = relationship.indexOf('.');
			const resource = dot === -1 ? relationship : relationship.slice(0, dot);
			const bucket = this.buckets.get(resource);
			const layout = getCacheResourceLayout(resource);
			if (dot === -1 && layout === 'root' && !this.relationships.has(resource)) {
				if (bucket && this.reverseScope.size > 0) {
					for (const bucketKey of bucket.keys()) this.reverseScope.delete(`${resource}.${bucketKey}`);
				}
				this.buckets.delete(resource);
				if (this.structureMaps) this._dropStructures(resource);
				continue;
			}
			const scope = dot === -1 ? '' : relationship.slice(dot + 1);
			const resourceRels = this.relationships.get(resource);
			const relList = resourceRels?.get(scope);
			if (!relList) continue;
			if (bucket) {
				for (const relId of relList) {
					const bucketKey = this._resolveBucketKey(resource, layout, scope, relId, bucket);
					bucket.delete(bucketKey);
					if (this.reverseScope.size > 0) this.reverseScope.delete(`${resource}.${bucketKey}`);
					this.relKeyOverrides?.delete(`${resource}\0${scope}\0${relId}`);
					if (this.structureMaps) this._dropStructure(resource, bucketKey);
				}
				if (bucket.size === 0) this.buckets.delete(resource);
			}
			resourceRels!.delete(scope);
			if (resourceRels!.size === 0) this.relationships.delete(resource);
		}
	}
}
