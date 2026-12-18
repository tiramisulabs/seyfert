import type { Awaitable } from '../../common';

export type AdapterRelationship = readonly [to: string, id: string];
/**
 * A cache value and the relationship derived by its resource model.
 * Keys must use `resource.id` or `resource.scope.id`; IDs and namespace segments cannot contain dots.
 * Each resource namespace must consistently use one of those layouts.
 * A physical key must keep the same relationship; adapters do not reconcile conflicting ownership.
 * Adapters assume these preconditions and do not validate them at runtime.
 */
export type AdapterEntry = readonly [key: string, value: any, relationship: AdapterRelationship];

/** Bounds for an atomic update of an existing numeric cache field. */
export interface AdapterIncrementOptions {
	/** Clamp the updated value to this finite minimum. Omission leaves the result unbounded below. */
	min?: number;
}

/**
 * Storage backend behind the cache.
 *
 * Gateway dispatch starts cache calls without awaiting the ones before them, so separate calls must take effect in
 * the order they are invoked: `set`, `patch`, `bulkSet`, `bulkPatch`, `remove`, `bulkRemove`, `removeToRelationship`,
 * `removeRelationship`, and `increment` apply in invocation order, and a read observes every write invoked before it
 * and none invoked after it. Only the entries inside one bulk call may apply concurrently or in any order.
 * Preparation work, such as a read before a patch or sending a large batch in chunks, must not let a later call
 * apply before an earlier one.
 */
export interface Adapter {
	isAsync: boolean;

	start(): Awaitable<void>;

	scan(query: string, keys?: false): Awaitable<any[]>;
	scan(query: string, keys: true): Awaitable<string[]>;
	scan(query: string, keys?: boolean): Awaitable<(any | string)[]>;

	bulkGet(keys: string[]): Awaitable<any[]>;
	get(keys: string): Awaitable<any | null>;

	/**
	 * Stores every entry atomically. The batch itself is not atomic and implementations may execute entries concurrently
	 * or out of order. If the operation rejects, any subset may already be committed, but no writes remain pending after
	 * the returned promise settles.
	 */
	bulkSet(entries: AdapterEntry[]): Awaitable<void>;
	/** Stores the value and relationship as one atomic operation. */
	set(key: string, value: any, relationship: AdapterRelationship): Awaitable<void>;

	/**
	 * Patches every entry atomically. The batch itself is not atomic and implementations may execute entries concurrently
	 * or out of order. If the operation rejects, any subset may already be committed, but no writes remain pending after
	 * the returned promise settles.
	 */
	bulkPatch(entries: AdapterEntry[]): Awaitable<void>;
	/** Patches the value and stores its relationship as one atomic operation. */
	patch(key: string, value: any, relationship: AdapterRelationship): Awaitable<void>;

	/**
	 * Atomically adds a finite delta to an own, finite numeric field of an existing object record and returns its new value.
	 * Returns undefined without writing for missing/expired records, non-record values (including arrays),
	 * and missing/nonnumeric fields.
	 * Preserves other fields and the owning relationship, using the adapter's normal patch expiration policy.
	 * Invalid delta/min values or a nonfinite result reject without modifying the entry. No work remains pending
	 * after the returned promise settles. Implementations must serialize this operation with other writes to the key.
	 * Omit this capability when the backend cannot provide an atomic update; a get followed by patch is insufficient.
	 */
	increment?(
		key: string,
		field: string,
		delta: number,
		options?: AdapterIncrementOptions,
	): Awaitable<number | undefined>;

	values(to: string): Awaitable<any[]>;

	keys(to: string): Awaitable<string[]>;

	count(to: string): Awaitable<number>;

	/**
	 * Removes every entry atomically. The batch itself is not atomic and implementations may execute entries concurrently
	 * or out of order. If the operation rejects, any subset may already be committed, but no removals remain pending after
	 * the returned promise settles.
	 */
	bulkRemove(keys: string[]): Awaitable<void>;
	/** Removes the value and its owning relationship as one logical operation. */
	remove(key: string): Awaitable<void>;

	flush(): Awaitable<void>;

	contains(to: string, keys: string): Awaitable<boolean>;

	getToRelationship(to: string): Awaitable<string[]>;

	/** Removes the selected values and relationships owned by `to`. */
	removeToRelationship(to: string, keys: string | string[]): Awaitable<void>;

	/** Removes every value and relationship owned by the supplied relationships. */
	removeRelationship(to: string | string[]): Awaitable<void>;
}
