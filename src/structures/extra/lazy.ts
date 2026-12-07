const LAZY_KEYS = Symbol('seyfert.lazyKeys');

type LazyFactories<T> = { [K in keyof T as T[K] extends (...args: any[]) => any ? never : K]?: (self: T) => T[K] };

function ownValue(target: object, key: PropertyKey, value: unknown) {
	Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
	return value;
}

/**
 * Builds each property on first access and stores it on the instance, so a structure only pays for the method
 * namespaces it uses. Assigning the property replaces it, like a plain field.
 * `__patchThis` skips these keys, so payload fields with the same name never shadow them.
 * @internal
 */
export function defineLazyProperties<T extends object>(
	structure: abstract new (...args: any[]) => T,
	factories: LazyFactories<NoInfer<T>>,
) {
	const prototype = structure.prototype as T;
	const keys = new Set(lazyKeysOf(prototype));
	for (const [key, factory] of Object.entries(factories) as [string, (self: T) => unknown][]) {
		keys.add(key);
		Object.defineProperty(prototype, key, {
			get(this: T) {
				return ownValue(this, key, factory(this));
			},
			set(this: T, value: unknown) {
				ownValue(this, key, value);
			},
			enumerable: false,
			configurable: true,
		});
	}
	Object.defineProperty(prototype, LAZY_KEYS, { value: keys, configurable: true });
}

/** @internal */
export function lazyKeysOf(target: object): ReadonlySet<string> | undefined {
	return (target as { [LAZY_KEYS]?: ReadonlySet<string> })[LAZY_KEYS];
}

/** @internal */
export function mergeLazyKeys(target: object, ...sources: object[]) {
	const keys = new Set(lazyKeysOf(target));
	for (const source of sources) {
		for (const key of lazyKeysOf(source) ?? []) keys.add(key);
	}
	if (keys.size) Object.defineProperty(target, LAZY_KEYS, { value: keys, configurable: true });
}
