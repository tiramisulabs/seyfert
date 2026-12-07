import { MemoryAdapter } from '../../adapters/default';
import type { Adapter } from '../../adapters/types';

const defaultMemoryGet = MemoryAdapter.prototype.get;
const defaultMemoryGetToRelationship = MemoryAdapter.prototype.getToRelationship;
const defaultMemoryBulkGet = MemoryAdapter.prototype.bulkGet;
const defaultMemoryValues = MemoryAdapter.prototype.values;

export function hasNamespacePrefix(namespace: string, id: string): boolean {
	return id.length > namespace.length && id.charCodeAt(namespace.length) === 46 && id.startsWith(namespace);
}

export function isDirectMemoryGet(adapter: Adapter): adapter is MemoryAdapter<any> {
	return adapter instanceof MemoryAdapter && adapter.get === defaultMemoryGet;
}

export function isDirectMemoryBulkGet(adapter: Adapter): adapter is MemoryAdapter<any> {
	return adapter instanceof MemoryAdapter && adapter.bulkGet === defaultMemoryBulkGet;
}

export function isDirectMemoryValues(adapter: Adapter): adapter is MemoryAdapter<any> {
	return (
		adapter instanceof MemoryAdapter &&
		adapter.getToRelationship === defaultMemoryGetToRelationship &&
		adapter.bulkGet === defaultMemoryBulkGet &&
		adapter.values === defaultMemoryValues
	);
}

export function readDirectMemory(adapter: MemoryAdapter<any>, namespace: string, bucketKey: string): any {
	const bucket = adapter.buckets.get(namespace);
	if (!bucket) return null;
	const data = bucket.get(bucketKey);
	if (data === undefined && !bucket.has(bucketKey)) return null;
	return adapter.options.decode(data!);
}

export function nullToUndefined<T>(data: T | null | undefined): T | undefined {
	return data ?? undefined;
}

export function filterTruthy<T>(items: T[]): T[] {
	let out: T[] | undefined;
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item) {
			if (out) out.push(item);
		} else if (!out) {
			out = items.slice(0, i);
		}
	}
	return out ?? items;
}

export function prefixNamespaceIds(namespace: string, ids: string[]): string[] {
	const len = ids.length;
	const out = new Array<string>(len);
	for (let i = 0; i < len; i++) out[i] = `${namespace}.${ids[i]!}`;
	return out;
}
