import { createValidationMetadata, SeyfertError } from '../../common/it/error';
import type { AdapterIncrementOptions } from './types';

export type CacheResourceLayout = 'root' | 'guild-indexed' | 'guild-keyed' | 'message' | 'custom';

const resourceLayouts = new Map<string, Exclude<CacheResourceLayout, 'custom'>>([
	['guild', 'root'],
	['user', 'root'],
	['channel', 'guild-indexed'],
	['emoji', 'guild-indexed'],
	['presence', 'guild-keyed'],
	['role', 'guild-indexed'],
	['stage_instance', 'guild-indexed'],
	['sticker', 'guild-indexed'],
	['overwrite', 'guild-indexed'],
	['ban', 'guild-keyed'],
	['member', 'guild-keyed'],
	['voice_state', 'guild-keyed'],
	['message', 'message'],
]);

export function getCacheResourceLayout(resource: string): CacheResourceLayout {
	return resourceLayouts.get(resource) ?? 'custom';
}

/** @internal True when `key` already starts with `${namespace}.`. */
export function hasNamespacePrefix(namespace: string, key: string): boolean {
	return key.length > namespace.length && key.charCodeAt(namespace.length) === 46 && key.startsWith(namespace);
}

/**
 * @internal The bucket key MemoryAdapter stores an id under: `scope.id`, or `id` without a scope.
 * An id that already carries the namespace keeps the rest of it.
 */
export function bucketKeyOf(namespace: string, id: string, scope?: string): string {
	if (hasNamespacePrefix(namespace, id)) return id.slice(namespace.length + 1);
	return scope === undefined ? id : `${scope}.${id}`;
}

/** @internal The cache key of an id: its bucket key prefixed with the namespace. */
export function namespacedKey(namespace: string, id: string, scope?: string): string {
	return hasNamespacePrefix(namespace, id) ? id : `${namespace}.${bucketKeyOf(namespace, id, scope)}`;
}

export function needsCacheStorageIndex(key: string, namespace: string) {
	return !hasNamespacePrefix(namespace, key);
}

/** @internal Validates and prepares a copy before either memory adapter changes storage or expiration. */
export function prepareIncrement(data: unknown, field: string, delta: number, options?: AdapterIncrementOptions) {
	if (!Number.isFinite(delta)) {
		throw new SeyfertError('BAD_OPTION', {
			metadata: createValidationMetadata('finite increment delta', delta),
		});
	}
	if (options?.min !== undefined && !Number.isFinite(options.min)) {
		throw new SeyfertError('BAD_OPTION', {
			metadata: createValidationMetadata('finite increment minimum', options.min),
		});
	}
	if (typeof data !== 'object' || data === null || Array.isArray(data) || !Object.hasOwn(data, field)) return;
	const previous = (data as Record<string, unknown>)[field];
	if (typeof previous !== 'number' || !Number.isFinite(previous)) return;
	const value = Math.max(options?.min ?? Number.NEGATIVE_INFINITY, previous + delta);
	if (!Number.isFinite(value)) {
		throw new SeyfertError('BAD_OPTION', {
			metadata: createValidationMetadata('finite increment result', value),
		});
	}
	return { value, data: { ...data, [field]: value } };
}
