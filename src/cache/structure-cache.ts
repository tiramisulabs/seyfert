import type { MemoryAdapter } from './adapters/default';
import type { Adapter } from './adapters/types';
import { isStockMemoryAdapter, usesDefaultKeys } from './resources/default/read';

/** Which resources reuse built structures between reads. `true` enables every resource. */
export type CacheStructuresOptions = boolean | Partial<Record<CacheStructureResource, boolean>>;

export type CacheStructureResource = 'guilds' | 'channels' | 'roles' | 'overwrites';

/** @internal */
export function structuresEnabled(options: CacheStructuresOptions | undefined, resource: CacheStructureResource) {
	return options === true || (typeof options === 'object' && options[resource] === true);
}

/**
 * Keeps the structure built from each MemoryAdapter entry until the adapter changes or drops that entry.
 *
 * The adapter holds a reference to `entries` and deletes from it on every write, increment, or removal of the same
 * bucket key, and clears it on a flush or a whole-resource removal. A hit is therefore a single map lookup that never
 * reads or decodes the stored payload. Eligibility is checked once per adapter: only a stock MemoryAdapter read with the
 * resource's stock keys invalidates every write, so any other adapter or key scheme keeps building on every read.
 * @internal
 */
export class StructureCache<V> {
	private readonly entries = new Map<string, V>();
	private bound?: Adapter;
	private memory?: MemoryAdapter<any>;
	private namespace = '';

	/**
	 * The adapter to read misses through, or undefined when this resource cannot reuse structures with its current
	 * adapter. Rebinds, dropping every kept structure, when the resource's adapter changes.
	 */
	source<R extends { adapter: Adapter; namespace: string }, K extends keyof R>(
		resource: R,
		method: K,
		stock: R[K],
	): MemoryAdapter<any> | undefined {
		const adapter = resource.adapter;
		if (adapter !== this.bound) {
			this.dispose();
			this.bound = adapter;
			if (isStockMemoryAdapter(adapter) && usesDefaultKeys(resource, method, stock)) {
				this.memory = adapter;
				this.namespace = resource.namespace;
				adapter.watchStructures(this.namespace, this.entries);
			}
		}
		return this.memory;
	}

	read<C>(memory: MemoryAdapter<any>, bucketKey: string, build: (raw: any, context: C) => V | undefined, context: C) {
		const kept = this.entries.get(bucketKey);
		if (kept !== undefined) return kept;
		const raw = memory.readEntry(this.namespace, bucketKey);
		if (!raw) return;
		const structure = build(raw, context);
		if (structure !== undefined) this.entries.set(bucketKey, structure);
		return structure;
	}

	/** Stops watching the bound adapter and drops every kept structure. */
	dispose() {
		this.memory?.unwatchStructures(this.namespace, this.entries);
		this.memory = undefined;
		this.bound = undefined;
		this.entries.clear();
	}
}
