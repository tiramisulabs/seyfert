import { promises } from 'node:fs';
import { basename, join, normalize, sep } from 'node:path';
import type { Cache } from '../../cache';
import { type APIPartialEmoji, FormattingPatterns, GatewayIntentBits } from '../../types';
import type { ColorResolvable, EmojiResolvable } from '../types/resolvables';
import type { ObjectToLower, ObjectToSnake, TypeArray } from '../types/util';
import { DiscordEpoch, EmbedColors } from './constants';
import { SeyfertError } from './error';
import type { Logger } from './logger';

export { type FakePromiseResult, fakePromise } from './fake-promise';

/**
 * Calculates the shard ID for a guild based on its ID.
 * @param guildId The ID of the guild.
 * @param shards The number of shards to calculate the ID for.
 * @returns The shard ID.
 */
export function calculateShardId(guildId: string, shards?: number) {
	return Number((BigInt(guildId) >> 22n) % BigInt(shards ?? 1));
}

// It is used for resolve color for better performance
const ColorLookup: { [key: string]: number } = {
	Random: -1, // Special value for random color
	...EmbedColors,
};

/**
 * Resolves the color to a numeric representation.
 * @param color The color to resolve.
 * @returns The numeric representation of the color.
 */
export function resolveColor(color: ColorResolvable): number {
	const type = typeof color;

	if (type === 'number') {
		if (!Number.isInteger(color) || (color as number) < 0 || (color as number) > 0xffffff)
			throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid color: ${color}` } });
		return color as number;
	}

	if (type === 'string') {
		const lookupColor = ColorLookup[color as keyof typeof EmbedColors];
		if (lookupColor != null) {
			return lookupColor === -1 ? Math.floor(Math.random() * (0xffffff + 1)) : lookupColor;
		}
		if ((color as string).startsWith('#')) {
			const hex = (color as string).slice(1);
			if (!/^[\da-f]+$/i.test(hex))
				throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid color: ${color}` } });
			const value = Number.parseInt(hex, 16);
			if (value > 0xffffff)
				throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid color: ${color}` } });
			return value;
		}
		return EmbedColors.Default;
	}

	if (Array.isArray(color) && color.length >= 3) {
		const [red, green, blue] = color;
		if ([red, green, blue].every(value => Number.isInteger(value) && value >= 0 && value <= 255))
			return (red << 16) | (green << 8) | blue;
		throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid color: ${color}` } });
	}

	return EmbedColors.Default;
}

/**
 * Delays the resolution of a Promise by the specified time.
 * @param time The time in milliseconds to delay the resolution.
 * @param result The value to resolve with after the delay.
 * @returns A Promise that resolves after the specified time with the provided result.
 */
export function delay<T>(time: number, result?: T): Promise<T> {
	return new Promise(r => setTimeout(r, time, result));
}

/**
 * Checks if a given value is an object.
 * @param o The value to check.
 * @returns `true` if the value is an object, otherwise `false`.
 */
export function isObject(o: any): o is Record<string, unknown> {
	return o && typeof o === 'object' && !Array.isArray(o);
}

export function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
	return (
		((typeof value === 'object' && value !== null) || typeof value === 'function') &&
		typeof (value as PromiseLike<T>).then === 'function'
	);
}

function isPlainObject(o: unknown): o is Record<string, unknown> {
	if (!o || typeof o !== 'object') return false;
	const proto = Object.getPrototypeOf(o);
	return proto === Object.prototype || proto === null;
}

/**
 * Merges multiple options objects together, deeply extending objects.
 * @param defaults The default options object.
 * @param options Additional options objects to merge.
 * @returns The merged options object.
 */
export function MergeOptions<T>(defaults: any, ...options: any[]): T {
	const option = options.shift();
	if (!option) {
		return defaults;
	}

	return MergeOptions(
		{
			...option,
			...Object.fromEntries(
				Object.entries(defaults).map(([key, value]) => [
					key,
					isObject(value) ? MergeOptions(value, option?.[key] || {}) : (option?.[key] ?? value),
				]),
			),
		},
		...options,
	);
}

/**
 * Splits an array into two arrays based on the result of a predicate function.
 * @param arr The array to split.
 * @param func The predicate function used to test elements of the array.
 * @returns An object containing two arrays: one with elements that passed the test and one with elements that did not.
 */
export function filterSplit<Element, Never = Element>(
	arr: (Element | Never)[],
	func: (value: Element | Never) => boolean,
) {
	const expect: Element[] = [];
	const never: Never[] = [];

	for (const element of arr) {
		const test = func(element);
		if (test) expect.push(element as Element);
		else never.push(element as Never);
	}

	return { expect, never };
}

/** What a handler's `reloadFiles()` did with each file it reloaded. */
export interface HandlerReloadResult {
	/** Files whose entries were replaced with the newly loaded ones. */
	reloaded: string[];
	/** Files that failed to import or came back empty; their previous entries are kept. */
	failed: { path: string; error: unknown }[];
}

/** Lazy module namespaces keyed by source path, as returned by `import.meta.glob()`. */
export type HandlerModules = Readonly<Record<string, () => Promise<unknown>>>;

/** @internal */
export function isHandlerFile(path: string) {
	return path.endsWith('.js') || (!path.endsWith('.d.ts') && path.endsWith('.ts'));
}

/** @internal */
export async function getHandlerFiles(dir: string, filter: (path: string) => boolean) {
	const files: string[] = [];
	for (const entry of await promises.readdir(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...(await getHandlerFiles(path, filter)));
		else if (filter(path)) files.push(path);
	}
	return files;
}

const bundledPrefix = `seyfert:${sep}`;

/**
 * Represents a base handler class.
 */
export class BaseHandler {
	/**
	 * Initializes a new instance of the BaseHandler class.
	 * @param logger The logger instance.
	 */
	constructor(protected logger: Logger) {}

	/**
	 * Filters a file path.
	 * @param path The path to filter.
	 * @returns `true` if the path passes the filter, otherwise `false`.
	 */
	filter = (path: string) => !!path;

	/**
	 * Recursively retrieves all files in a directory.
	 * @param dir The directory path.
	 * @returns A Promise that resolves to an array of file paths.
	 */
	protected getFiles(dir: string) {
		return getHandlerFiles(dir, path => this.filter(path));
	}

	/** @internal */
	protected async loadSource<T>(source: string | HandlerModules) {
		if (typeof source === 'string') return this.loadFilesK<T>(await this.getFiles(source));

		const pending = new Set<string>();
		const imports = Object.entries(source)
			.filter(([path]) => this.filter(path))
			.map(async ([key, load]) => {
				const path = bundledPrefix + normalize(key);
				pending.add(key);
				try {
					const file = (await load()) as T;
					pending.delete(key);
					return { name: basename(path), file, path };
				} catch (error) {
					this.logger.error(`Failed to import bundled module ${key}`);
					throw error;
				}
			});
		if (!imports.length) return [];

		const timer = setTimeout(() => {
			this.logger.warn(
				`Still waiting for bundled modules after 3s: ${[...pending].join(', ')}. ` +
					'If a handler imports the entry point that awaits client.start(), move the client to a separate module.',
			);
		}, 3000);
		return Promise.all(imports).finally(() => clearTimeout(timer));
	}

	/**
	 * Loads files from given paths.
	 * @param paths The paths of the files to load.
	 * @returns A Promise that resolves to an array of loaded files.
	 */
	protected loadFiles<T extends NonNullable<unknown>>(paths: string[]): Promise<T[]> {
		return Promise.all(paths.map(path => magicImport(path).then(file => file.default ?? file)));
	}

	/**
	 * Loads files from given paths along with additional information.
	 * @param paths The paths of the files to load.
	 * @returns A Promise that resolves to an array of objects containing name, file, and path.
	 */
	protected loadFilesK<T>(paths: string[]): Promise<{ name: string; file: T; path: string }[]> {
		return Promise.all(
			paths.map(path =>
				magicImport(path).then(file => {
					return {
						name: basename(path),
						file,
						path,
					};
				}),
			),
		);
	}
}

/** @internal Throws `RELOAD_NOT_SUPPORTED` where modules cannot be re-imported. */
export function assertReloadSupported() {
	if (isCloudflareWorker()) {
		throw new SeyfertError('RELOAD_NOT_SUPPORTED', {
			metadata: { detail: 'Reload in Cloudflare worker is not supported' },
		});
	}
}

/** @internal */
export function invalidateModule(path: string) {
	assertReloadSupported();
	if (path.startsWith(bundledPrefix)) {
		throw new SeyfertError('RELOAD_NOT_SUPPORTED', {
			metadata: { path, detail: 'Bundled modules cannot be reloaded. Rebuild the application instead.' },
		});
	}
	// bun-ignore TS100091 Bundled handlers are rejected above. Only filesystem modules can be reloaded.
	delete require.cache[require.resolve(path)];
}

/**
 * @internal Re-imports a file bypassing the require cache. A direct CommonJS export that matches
 * `isDirect` is exposed as `default`, the way the loader sees files registered before the handler.
 */
export async function importForReload(filePath: string, isDirect: (imported: any) => boolean) {
	invalidateModule(filePath);
	const imported = await magicImport(filePath);
	const file = isDirect(imported) && imported.default == null ? { ...imported, default: imported } : (imported ?? {});
	return { imported, file };
}

/**
 * @internal Reloads each file and reports which ones reloaded or failed. Failed files keep their previous
 * entries. With `stopIfFail`, it stops at the first failure and throws `RELOAD_FAILED` carrying the report.
 */
export async function reloadEachFile(
	logger: Logger,
	files: Iterable<string>,
	reloadFile: (path: string) => Promise<unknown>,
	stopIfFail: boolean,
	noun: string,
): Promise<HandlerReloadResult> {
	assertReloadSupported();
	const result: HandlerReloadResult = { reloaded: [], failed: [] };
	for (const path of files) {
		try {
			await reloadFile(path);
			result.reloaded.push(path);
		} catch (error) {
			result.failed.push({ path, error });
			if (stopIfFail) break;
			logger.warn(
				`${noun[0]!.toUpperCase()}${noun.slice(1)} file could not be reloaded; keeping its previous ${noun}s`,
				path,
				error,
			);
		}
	}
	if (stopIfFail && result.failed.length) {
		throw new SeyfertError('RELOAD_FAILED', {
			metadata: { ...result, detail: `${result.failed.length} ${noun} file(s) could not be reloaded.` },
			cause: result.failed[0]!.error,
		});
	}
	return result;
}

/** @internal Replaces a file's entries in place, at the position of its first previous entry. */
export function replaceFileEntries<T extends { __filePath?: string }>(
	entries: T[],
	filePath: string,
	next: readonly T[],
) {
	const index = entries.findIndex(entry => entry.__filePath === filePath);
	for (let i = entries.length - 1; i >= 0; i--) {
		if (entries[i]!.__filePath === filePath) entries.splice(i, 1);
	}
	entries.splice(index === -1 ? entries.length : index, 0, ...next);
}

/**
 * Convert a camelCase object to snake_case.
 * @param target The object to convert.
 * @returns The converted object.
 */
export function toSnakeCase<Obj extends Record<string, any>>(target: Obj): ObjectToSnake<Obj> {
	return renameKeysDeep(target, snakeKey) as ObjectToSnake<Obj>;
}

/**
 * Convert a snake_case object to camelCase.
 * @param target The object to convert.
 * @returns The converted object.
 */
export function toCamelCase<Obj extends Record<string, any>>(target: Obj): ObjectToLower<Obj> {
	return renameKeysDeep(target, camelKey) as ObjectToLower<Obj>;
}

// Payload keys come from a small fixed vocabulary, but user data can also flow through (snowflake-keyed maps,
// custom fields), so the memo only holds keys that actually change and is reset once it grows past the cap.
const RENAMED_KEYS_LIMIT = 4096;

function memoizeKeyRename(rename: (key: string) => string, changes: (key: string) => boolean) {
	const renamed = new Map<string, string>();
	return (key: string) => {
		if (!changes(key)) return key;
		let result = renamed.get(key);
		if (result === undefined) {
			if (renamed.size >= RENAMED_KEYS_LIMIT) renamed.clear();
			result = rename(key);
			renamed.set(key, result);
		}
		return result;
	};
}

const UPPERCASE = /[A-Z]/;
const camelKey = memoizeKeyRename(
	key => ReplaceRegex.camel(key),
	key => key.includes('_'),
);
const snakeKey = memoizeKeyRename(
	key => ReplaceRegex.snake(key),
	key => UPPERCASE.test(key),
);

/**
 * Assigns the camelCase form of `data` onto `target`, like `Object.assign(target, toCamelCase(data))` without the
 * intermediate object. Keys in `skip` (camelCase) are left untouched on `target`.
 * @internal
 */
export function assignCamelCase<T extends object>(target: T, data: Record<string, any>, skip?: ReadonlySet<string>): T {
	const writable = target as Record<string, unknown>;
	for (const key of Object.keys(data)) {
		const renamed = camelKey(key);
		if (skip?.has(renamed)) continue;
		writable[renamed] = renameValue(data[key], camelKey);
	}
	return target;
}

/** Renames keys through plain objects and plain objects directly inside arrays; other values are kept as-is. */
function renameKeysDeep(target: Record<string, any>, rename: (key: string) => string): Record<string, any> {
	const result: Record<string, any> = {};
	for (const key of Object.keys(target)) {
		result[rename(key)] = renameValue(target[key], rename);
	}
	return result;
}

function renameValue(value: unknown, rename: (key: string) => string): unknown {
	if (Array.isArray(value)) {
		const renamed = new Array(value.length);
		for (let i = 0; i < value.length; i++) {
			const item = value[i];
			renamed[i] = isPlainObject(item) ? renameKeysDeep(item, rename) : item;
		}
		return renamed;
	}
	return isPlainObject(value) ? renameKeysDeep(value, rename) : value;
}

export const ReplaceRegex = {
	camel: (s: string) => {
		return s.replace(/_([a-z0-9])/gi, (_, char) => char.toUpperCase());
	},
	snake: (s: string) => {
		return s.replace(/[A-Z]/g, a => `_${a.toLowerCase()}`);
	},
};

export async function magicImport(path: string) {
	try {
		// bun-ignore TS100064 Filesystem discovery only. Bundled handlers use generated imports.
		return require(path);
	} catch {
		// Keeps `import()` out of the CommonJS emit, which would otherwise rewrite it to `require`.
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		return new Function('path', 'return import(`file:///${path}?update=${Date.now()}`)')(path);
	}
}

export type OnFailCallback = (error: unknown) => any;

export function lazyLoadPackage<T>(mod: string): T | undefined {
	try {
		// bun-ignore TS100064 Seyfert probes optional runtime built-ins such as node:worker_threads here.
		return require(mod);
	} catch (e) {
		console.log(`Cannot import ${mod}`, e);
		return;
	}
}

export function isCloudflareWorker() {
	//@ts-expect-error
	return process.platform === 'browser';
}

/**
 *
 * Converts a Discord snowflake to its unix millisecond timestamp.
 * @param id The snowflake to convert.
 * @returns The unix millisecond timestamp.
 */
export function snowflakeToTimestamp(id: string): number {
	return Number((BigInt(id) >> 22n) + DiscordEpoch);
}

export function resolvePartialEmoji(emoji: EmojiResolvable): APIPartialEmoji | undefined {
	if (typeof emoji === 'string') {
		const groups: Partial<APIPartialEmoji> | undefined = emoji.match(FormattingPatterns.Emoji)?.groups;
		if (groups) {
			return {
				animated: !!groups.animated,
				name: groups.name!,
				id: groups.id!,
			};
		}
		if (emoji.includes('%')) {
			emoji = decodeURIComponent(emoji);
		}
		if (!(emoji.includes(':') || emoji.match(/\d{17,20}/g))) {
			return { name: emoji, id: null };
		}
		return;
	}

	if (!emoji.name) return;
	if (!emoji.id) return { name: emoji.name, id: null };
	return { id: emoji.id, name: emoji.name, animated: !!emoji.animated };
}

export async function resolveEmoji(emoji: EmojiResolvable, cache: Cache): Promise<APIPartialEmoji | undefined> {
	const partial = resolvePartialEmoji(emoji);
	if (partial) return partial;

	if (typeof emoji === 'string') {
		if (!emoji.match(/\d{17,20}/g)) return;
		const fromCache = await cache.emojis?.get(emoji);
		return (
			fromCache && {
				animated: fromCache.animated,
				id: fromCache.id,
				name: fromCache.name,
			}
		);
	}

	if (emoji.id) {
		const fromCache = await cache.emojis?.get(emoji.id);
		if (fromCache)
			return {
				animated: fromCache.animated,
				id: fromCache.id,
				name: fromCache.name,
			};
	}
	return;
}

export function encodeEmoji(rawEmoji: APIPartialEmoji) {
	return rawEmoji.id ? `${rawEmoji.name}:${rawEmoji.id}` : `${rawEmoji.name}`;
}

export function hasProps<T extends Record<any, any>>(target: T, props: TypeArray<keyof T>): boolean {
	if (Array.isArray(props)) {
		return props.every(x => hasProps(target, x));
	}
	if (!((props as T[number]) in target)) {
		return false;
	}
	if (typeof target[props] === 'string' && !target[props as T[number]].length) {
		return false;
	}
	return true;
}

export function hasIntent(intents: number, target: keyof typeof GatewayIntentBits | GatewayIntentBits) {
	const intent = typeof target === 'string' ? GatewayIntentBits[target] : target;
	return (intents & intent) === intent;
}

export function toArrayBuffer(buffer: Buffer | Uint8ClampedArray | Uint8Array): ArrayBuffer {
	const { buffer: ab, byteOffset, byteLength } = buffer;
	if (ab instanceof SharedArrayBuffer) {
		const copy = new ArrayBuffer(byteLength);
		new Uint8Array(copy).set(new Uint8Array(ab, byteOffset, byteLength));
		return copy;
	}
	return ab.slice(byteOffset, byteOffset + byteLength);
}

export function toBuffer(arrayBuffer: ArrayBuffer) {
	return Buffer.from(arrayBuffer);
}

export function assertString(value: unknown, message?: string): asserts value is string {
	if (!(typeof value === 'string' && value !== '')) {
		throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: message ?? 'Value is not a string' } });
	}
}
