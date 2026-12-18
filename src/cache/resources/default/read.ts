import { MemoryAdapter } from '../../adapters/default';
import type { Adapter } from '../../adapters/types';
import type { ReturnCache } from '../../index';

const defaultMemoryGet = MemoryAdapter.prototype.get;
const defaultMemoryGetToRelationship = MemoryAdapter.prototype.getToRelationship;
const defaultMemoryBulkGet = MemoryAdapter.prototype.bulkGet;
const defaultMemoryValues = MemoryAdapter.prototype.values;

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

const defaultMemoryMutations = [
	['writeEntry', MemoryAdapter.prototype.writeEntry],
	['set', MemoryAdapter.prototype.set],
	['patch', MemoryAdapter.prototype.patch],
	['bulkSet', MemoryAdapter.prototype.bulkSet],
	['bulkPatch', MemoryAdapter.prototype.bulkPatch],
	['increment', MemoryAdapter.prototype.increment],
	['remove', MemoryAdapter.prototype.remove],
	['bulkRemove', MemoryAdapter.prototype.bulkRemove],
	['removeToRelationship', MemoryAdapter.prototype.removeToRelationship],
	['removeRelationship', MemoryAdapter.prototype.removeRelationship],
	['flush', MemoryAdapter.prototype.flush],
] as const;

/**
 * True when reads and every mutation are the stock MemoryAdapter ones, which drop watched structures on each change.
 * A subclass or patched instance could change stored entries without dropping them, which would serve stale structures.
 */
export function isStockMemoryAdapter(adapter: Adapter): adapter is MemoryAdapter<any> {
	if (!isDirectMemoryGet(adapter)) return false;
	for (let i = 0; i < defaultMemoryMutations.length; i++) {
		const [method, stock] = defaultMemoryMutations[i]!;
		if (adapter[method] !== stock) return false;
	}
	return true;
}

/**
 * True when the resource keeps the stock key method, so `bucketKeyOf` gives its MemoryAdapter bucket key.
 * A subclass that overrides the key method, or a dotted namespace, takes the generic path.
 */
export function usesDefaultKeys<R extends { namespace: string }, K extends keyof R>(
	resource: R,
	method: K,
	stock: R[K],
) {
	return resource[method] === stock && resource.namespace.indexOf('.') === -1;
}

/**
 * Runs `build` on a cache read. A synchronous read stays synchronous with no promise or closure; a promise maps
 * through `then`.
 */
export function mapRead<T, R, C = undefined>(
	read: T | Promise<T>,
	build: (value: T, context: C) => R,
	context?: C,
): ReturnCache<R> {
	if (read instanceof Promise) return read.then(value => build(value, context as C)) as never;
	return build(read, context as C) as never;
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

export function prefixNamespaceIds(ids: string[], namespace: string): string[] {
	const len = ids.length;
	const out = new Array<string>(len);
	for (let i = 0; i < len; i++) out[i] = `${namespace}.${ids[i]!}`;
	return out;
}
