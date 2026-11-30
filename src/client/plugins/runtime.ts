import { MergeOptions } from '../../common';
import type { GatewayDispatchPayload } from '../../types';
import type { BaseClient, BaseClientOptions } from '../base';
import { type GatewayIntentInput, resolveGatewayIntents } from '../intents';
import { createPluginApi } from './api';
import { SeyfertPluginAggregateError, wrapRecordError } from './errors';
import { nextPluginContributionSequence, orderedPluginContributions, type PluginOrderedContribution } from './order';
import {
	activatePluginEventListeners,
	addPluginDiagnostic,
	addPluginGlobalMiddlewares,
	bindPluginClient,
	cleanupPluginDynamicContributionMutations,
	cleanupPluginEventListeners,
	clonePluginOptions,
	createPluginContextFragment,
	createPluginRecord,
	createPluginRuntimeRegistry,
	installPluginClientMaps,
	installPluginMiddlewares,
	type PluginDefaultsContribution,
	type PluginListenerContribution,
	type PluginOptionContribution,
	type PluginOptionSources,
	type PluginRuntimeRecord,
	type PluginRuntimeRegistry,
	readonlyPluginOptions,
	resolvePluginIntents,
	runPluginRegister,
	validatePluginRequirements,
} from './registry';
import {
	cleanupPluginDynamicSharedContributions,
	clearSharedRegistryInstances,
	disposePluginSharedValues,
} from './shared';
import type {
	AnySeyfertPlugin,
	PluginAutocompleteNext,
	PluginAutocompletePayload,
	PluginCommandObserver,
	PluginGatewayDispatchNext,
	PluginGatewaySendPayload,
	PluginHookName,
	PluginHookPayload,
	PluginMiddlewareInvocation,
	PluginMiddlewareRun,
	ResolvedPluginList,
	SeyfertCommandDefaults,
	SeyfertComponentDefaults,
	SeyfertModalDefaults,
	SeyfertPluginOptions,
} from './types';

/**
 * Client-side plugin runtime: resolving plugins into client options, binding them to a client, running
 * lifecycle phases, and dispatching hooks, observers, wrappers, and gateway interceptors. Internal to Seyfert;
 * plugin authors use the API in `../plugins`.
 */

type CommandDefaults = SeyfertCommandDefaults;
type ComponentDefaults = SeyfertComponentDefaults;
type ModalDefaults = SeyfertModalDefaults;
type AnyFunction = (...args: unknown[]) => unknown;

export interface ResolvedClientPlugins {
	plugins: ResolvedPluginList;
	options: BaseClientOptions;
	registry: PluginRuntimeRegistry;
}

const defaultHookKeys = {
	commands: [
		'onBeforeMiddlewares',
		'onBeforeOptions',
		'onRunError',
		'onPermissionsFail',
		'onBotPermissionsFail',
		'onInternalError',
		'onMiddlewaresError',
		'onOptionsError',
		'onAfterRun',
	] as const satisfies readonly (keyof CommandDefaults)[],
	components: [
		'onBeforeMiddlewares',
		'onRunError',
		'onInternalError',
		'onMiddlewaresError',
		'onAfterRun',
	] as const satisfies readonly (keyof ComponentDefaults)[],
	modals: [
		'onBeforeMiddlewares',
		'onRunError',
		'onInternalError',
		'onMiddlewaresError',
		'onAfterRun',
	] as const satisfies readonly (keyof ModalDefaults)[],
} satisfies Record<PluginDefaultsContribution['kind'], readonly string[]>;

export function resolveClientPlugins(
	defaults: BaseClientOptions,
	options: BaseClientOptions = {},
): ResolvedClientPlugins {
	const registry = createPluginRuntimeRegistry(options.plugins as readonly AnySeyfertPlugin[] | undefined);
	const userOptions = omitPlugins(options);
	// Register-phase `options.set` fragments land here directly through addPluginOptionFragment.
	const sources: PluginOptionSources = { defaults, pluginOptions: [], userOptions };
	registry.optionSources = sources;
	const addPluginOption = (record: PluginRuntimeRecord, fragment: SeyfertPluginOptions) => {
		sources.pluginOptions.push({
			record,
			fragment: clonePluginOptions(fragment),
			sequence: nextPluginContributionSequence(registry),
			scope: 'register',
		});
	};

	for (const record of registry.records) {
		const contextFragment = createPluginContextFragment(record, registry);
		if (contextFragment) addPluginOption(record, contextFragment);
		if (record.plugin.globalMiddlewares?.length) {
			const globalMiddlewares = record.plugin.globalMiddlewares as readonly string[];
			addPluginGlobalMiddlewares(registry, record, globalMiddlewares);
			addPluginOption(record, { globalMiddlewares: globalMiddlewares as never });
		}

		const current = readonlyPluginOptions(
			MergeOptions<BaseClientOptions>(
				defaults,
				...sources.pluginOptions.map(contribution => contribution.fragment),
				userOptions,
			),
		);
		try {
			const fragment = record.plugin.options?.(current);
			if (fragment) addPluginOption(record, fragment);
		} catch (error) {
			throw wrapRecordError(record, 'options', error);
		}

		runPluginRegister(record, registry);
	}
	validatePluginRequirements(registry, 'capability');

	return { plugins: registry.plugins, options: composePluginClientOptions(sources, registry), registry };
}

export function bindClientPlugins(client: BaseClient, registry: PluginRuntimeRegistry) {
	bindPluginClient(registry, client);
	installPluginClientMaps(client, registry);
	installPluginMiddlewares(client, registry);
}

export function refreshClientPluginOptions(client: BaseClient, registry: PluginRuntimeRegistry) {
	const sources = registry.optionSources;
	if (!sources) return;
	client.options = composePluginClientOptions(sources, registry);
}

/**
 * Merges defaults, plugin fragments, and user options, then composes the values that must
 * accumulate instead of being overwritten: context, scopes, global middlewares, and default hooks.
 */
function composePluginClientOptions(sources: PluginOptionSources, registry: PluginRuntimeRegistry) {
	const { defaults, userOptions } = sources;
	const fragments = sources.pluginOptions.map(contribution => contribution.fragment);
	const merged = MergeOptions<BaseClientOptions>(defaults, ...fragments, userOptions);
	merged.plugins = registry.plugins;
	composeContext(merged, defaults, fragments, userOptions);
	composeContextScopes(merged, defaults, fragments, userOptions);
	composeGlobalMiddlewares(merged, sources, registry);
	for (const kind of ['commands', 'components', 'modals'] as const) {
		const contributions = collectPluginDefaultContributions(sources.pluginOptions, registry.pluginDefaults, kind);
		composeDefaults(
			merged[kind]?.defaults,
			defaults[kind]?.defaults,
			contributions,
			userOptions[kind]?.defaults,
			defaultHookKeys[kind],
		);
		if (kind === 'commands') {
			composeCommandProps(
				merged.commands?.defaults,
				defaults.commands?.defaults,
				contributions,
				userOptions.commands?.defaults,
			);
		}
	}
	return merged;
}

export function resolveClientPluginIntents(client: BaseClient, base?: GatewayIntentInput) {
	return resolvePluginIntents(client.pluginRegistry, resolveGatewayIntents(base));
}

/** @internal */
export function runPluginMiddlewareWrappers(
	client: BaseClient,
	invocation: PluginMiddlewareInvocation,
	run: PluginMiddlewareRun,
) {
	const dispatch = activePluginContributions(client.pluginRegistry.middlewareWrappers).reduceRight<PluginMiddlewareRun>(
		(next, { wrapper }) =>
			invocation =>
				wrapper(invocation, next),
		run,
	);
	return dispatch(invocation);
}

export function runPluginAutocompleteWrappers(
	client: BaseClient,
	payload: PluginAutocompletePayload,
	run: PluginAutocompleteNext,
) {
	const wrappers = client.pluginRegistry.autocompleteWrappers;
	if (!wrappers.length) return run();

	const dispatch = orderedPluginContributions(wrappers).reduceRight<PluginAutocompleteNext>(
		(next, contribution) => () =>
			Promise.resolve(contribution.wrapper(payload, next)).catch(error => {
				throw wrapRecordError(contribution.record, 'autocomplete.wrap', error);
			}),
		run,
	);
	return dispatch();
}

export async function runPluginCommandObservers<K extends keyof PluginCommandObserver>(
	client: BaseClient,
	name: K,
	...args: Parameters<NonNullable<PluginCommandObserver[K]>>
) {
	for (const contribution of activePluginContributions(client.pluginRegistry.commandObservers)) {
		const observer = contribution.observer[name];
		if (!observer) continue;
		try {
			await (observer as (...args: unknown[]) => unknown)(...args);
		} catch (error) {
			client.logger.error(
				`[plugin:${contribution.record.plugin.name}] command observer "${String(name)}" failed`,
				error,
			);
		}
	}
}

export async function runPluginHooks<K extends PluginHookName>(
	client: BaseClient,
	name: K,
	...args: PluginHookPayload<K>
) {
	for (const contribution of activePluginContributions(client.pluginRegistry.hooks)) {
		if (contribution.name !== name) continue;
		try {
			await contribution.handler(...args);
		} catch (error) {
			await reportPluginHookFailure(client, name, wrapRecordError(contribution.record, `hook:${name}`, error));
		}
	}
}

async function reportPluginHookFailure(client: BaseClient, name: string, error: unknown) {
	for (const contribution of activePluginContributions(client.pluginRegistry.eventErrors)) {
		try {
			await contribution.handler(error, `hook:${name}`);
		} catch (observerError) {
			client.logger.warn('<Client>.hooks.onError', observerError, name);
		}
	}
	client.logger.warn('<Client>.hooks.onFail', error, name);
}

export async function applyPluginGatewayDispatchInterceptors(
	client: BaseClient,
	shardId: number,
	packet: GatewayDispatchPayload,
): Promise<GatewayDispatchPayload | null> {
	const interceptors = orderedPluginContributions(client.pluginRegistry.gatewayDispatchInterceptors);
	if (!interceptors.length) return packet;

	const run = async (index: number, current: GatewayDispatchPayload): Promise<GatewayDispatchPayload | null> => {
		const contribution = interceptors[index];
		if (!contribution) return current;

		let nextCalled = false;
		let nextResult: Promise<GatewayDispatchPayload | null> | undefined;
		let nextValue: GatewayDispatchPayload | null | undefined;
		const next: PluginGatewayDispatchNext = nextPacket => {
			if (nextCalled) {
				throw new Error('gateway.onDispatch next() was called multiple times.');
			}
			nextCalled = true;
			nextResult = run(index + 1, nextPacket ?? current).then(value => {
				nextValue = value;
				return value;
			});
			return nextResult;
		};

		let result: Awaited<ReturnType<typeof contribution.interceptor>>;
		try {
			result = await contribution.interceptor(current, next, { client, shardId });
			if (nextCalled) nextValue = await nextResult;
		} catch (error) {
			throw wrapRecordError(contribution.record, 'gateway.onDispatch', error);
		}

		if (nextCalled && nextValue === null) return null;
		if (result === null) {
			addPluginDiagnostic(client.pluginRegistry, contribution.record, {
				phase: 'gateway.onDispatch',
				severity: 'warn',
				code: 'gateway-dispatch-veto',
				message: `Gateway dispatch interceptor from plugin "${contribution.record.plugin.name}" vetoed a dispatch packet.`,
				data: { shardId, op: current.op, event: current.t },
			});
			return null;
		}

		if (nextCalled) return result ?? nextValue ?? current;
		return run(index + 1, result ?? current);
	};

	return run(0, packet);
}

export async function applyPluginGatewaySendPayloadWrappers(
	client: BaseClient,
	shardId: number,
	payload: PluginGatewaySendPayload['payload'],
) {
	let current = payload;
	for (const contribution of orderedPluginContributions(client.pluginRegistry.gatewaySendPayloadWrappers)) {
		let result: Awaited<ReturnType<typeof contribution.wrapper>>;
		try {
			result = await contribution.wrapper({ client, shardId, payload: current });
		} catch (error) {
			throw wrapRecordError(contribution.record, 'gateway.wrapSendPayload', error);
		}
		if (result === null) {
			addPluginDiagnostic(client.pluginRegistry, contribution.record, {
				phase: 'gateway.wrapSendPayload',
				severity: 'warn',
				code: 'gateway-send-payload-veto',
				message: `Gateway send payload wrapper from plugin "${contribution.record.plugin.name}" vetoed a payload.`,
				data: { shardId, op: current.op },
			});
			return null;
		}
		if (result !== undefined) current = result;
	}
	return current;
}

export async function setupClientPlugins(
	client: BaseClient & { plugins: ResolvedPluginList },
	plugins: ResolvedPluginList,
) {
	const completed: PluginRuntimeRecord[] = [];
	const registry = client.pluginRegistry as PluginRuntimeRegistry | undefined;
	const records = getPluginRecords(client, plugins);

	try {
		for (const record of records) {
			try {
				record.status = 'setting-up';
				if (registry) activatePluginEventListeners(registry, record);
				await record.plugin.setup?.(
					client as never,
					registry ? (createPluginApi(record, registry, 'setup') as never) : undefined,
				);
				record.status = 'ready';
				completed.push(record);
			} catch (error) {
				record.status = 'failed';
				const setupError = wrapRecordError(record, 'setup', error);
				if (registry) cleanupPluginEventListeners(registry, record);
				const cleanupErrors = await releasePluginRecord(client, registry, record);
				refreshClientPluginContributions(client);
				if (cleanupErrors.length) throw setupCleanupError([setupError, ...cleanupErrors], setupError);
				throw setupError;
			}
		}
	} catch (setupError) {
		try {
			await teardownPluginRecords(client, completed);
		} catch (teardownError) {
			throw setupCleanupError([setupError, teardownError], setupError);
		}
		throw setupError;
	}
}

export async function teardownClientPlugins(
	client: BaseClient & { plugins: ResolvedPluginList },
	plugins: readonly AnySeyfertPlugin[],
) {
	await teardownPluginRecords(client, getPluginRecords(client, plugins));
}

async function teardownPluginRecords(
	client: BaseClient & { plugins: ResolvedPluginList },
	records: readonly PluginRuntimeRecord[],
) {
	const errors: unknown[] = [];
	const registry = client.pluginRegistry as PluginRuntimeRegistry | undefined;

	try {
		for (const record of [...records].reverse()) {
			let failed = false;
			record.status = 'closing';
			if (registry) cleanupPluginEventListeners(registry, record);

			try {
				await record.plugin.teardown?.(
					client as never,
					registry ? (createPluginApi(record, registry, 'teardown') as never) : undefined,
				);
			} catch (error) {
				failed = true;
				errors.push(wrapRecordError(record, 'teardown', error, 'PLUGIN_TEARDOWN_FAILED'));
			} finally {
				// Teardown may still register listeners through a retained setup API.
				if (registry) cleanupPluginEventListeners(registry, record);
			}

			const releaseErrors = await releasePluginRecord(client, registry, record);
			if (releaseErrors.length) {
				failed = true;
				errors.push(...releaseErrors);
			}
			record.status = failed ? 'failed' : 'closed';
		}
	} finally {
		if (client.shared) clearSharedRegistryInstances(client.shared);
		refreshClientPluginContributions(client);
	}

	if (errors.length) {
		throw new SeyfertPluginAggregateError(
			'PLUGIN_TEARDOWN_FAILED',
			'<multiple>',
			'teardown',
			-1,
			errors,
			'Seyfert plugin teardown failed.',
		);
	}
}

/** Disposes a record's shared values and reverts everything it contributed after register. */
async function releasePluginRecord(
	client: BaseClient,
	registry: PluginRuntimeRegistry | undefined,
	record: PluginRuntimeRecord,
) {
	if (!registry) return [];
	const errors = [
		...(await disposePluginSharedValues(client.shared, registry, record)),
		...(await cleanupPluginDynamicSharedContributions(registry, record)),
	];
	cleanupPluginDynamicContributionMutations(registry, record);
	return errors;
}

function setupCleanupError(errors: unknown[], cause: unknown) {
	return new SeyfertPluginAggregateError(
		'PLUGIN_FAILED',
		'<multiple>',
		'setup',
		-1,
		errors,
		'Seyfert plugin setup failed and cleanup also failed.',
		cause,
	);
}

function getPluginRecords(
	client: BaseClient & { pluginRegistry?: PluginRuntimeRegistry },
	plugins: readonly AnySeyfertPlugin[],
) {
	const records = client.pluginRegistry?.records ?? [];
	return plugins.map(
		(plugin, index) => records.find(record => record.plugin === plugin) ?? createPluginRecord(plugin, index),
	);
}

function refreshClientPluginContributions(client: { refreshPluginContributions?: () => void }) {
	client.refreshPluginContributions?.();
}

function activePluginContributions<T extends PluginListenerContribution>(contributions: readonly T[]) {
	return orderedPluginContributions(contributions.filter(contribution => contribution.active));
}

function omitPlugins(options: BaseClientOptions): SeyfertPluginOptions {
	const { plugins: _plugins, ...rest } = options;
	return rest;
}

function composeContext(
	target: BaseClientOptions,
	defaults: BaseClientOptions,
	pluginOptions: readonly SeyfertPluginOptions[],
	userOptions: SeyfertPluginOptions,
) {
	const callbacks: NonNullable<BaseClientOptions['context']>[] = [];
	if (typeof defaults.context === 'function') callbacks.push(defaults.context);
	callbacks.push(
		...pluginOptions
			.map(fragment => fragment.context)
			.filter((callback): callback is NonNullable<BaseClientOptions['context']> => typeof callback === 'function'),
	);
	if (typeof userOptions.context === 'function') callbacks.push(userOptions.context);
	if (!callbacks.length) return;

	target.context = interaction =>
		callbacks.reduce<Record<string, unknown>>((context, callback) => Object.assign(context, callback(interaction)), {});
}

function composeContextScopes(
	target: BaseClientOptions,
	defaults: BaseClientOptions,
	pluginOptions: readonly SeyfertPluginOptions[],
	userOptions: SeyfertPluginOptions,
) {
	const scopes = [
		...(defaults.contextScopes ?? []),
		...pluginOptions.flatMap(fragment => fragment.contextScopes ?? []),
		...(userOptions.contextScopes ?? []),
	];
	if (scopes.length) target.contextScopes = scopes;
}

function composeGlobalMiddlewares(
	target: BaseClientOptions,
	{ defaults, pluginOptions, userOptions }: PluginOptionSources,
	registry: PluginRuntimeRegistry,
) {
	const registryMiddlewares = collectActiveRegistryGlobalMiddlewares(registry);
	const registryMiddlewareNames = new Set(
		[...registry.globalMiddlewares, ...registry.middlewares.filter(contribution => contribution.global)].map(
			contribution => contribution.name,
		),
	);
	const optionMiddlewares = pluginOptions.flatMap(contribution =>
		(contribution.fragment.globalMiddlewares ?? [])
			.map(name => String(name))
			.filter(name => !registryMiddlewareNames.has(name))
			.map(name => ({
				name,
				sequence: contribution.sequence,
			})),
	);
	const pluginMiddlewares = orderedPluginContributions<GlobalMiddlewareNameContribution>([
		...registryMiddlewares,
		...optionMiddlewares,
	]).map(contribution => contribution.name);
	const middlewares = uniqueMiddlewareNames([
		...(defaults.globalMiddlewares ?? []),
		...pluginMiddlewares,
		...(userOptions.globalMiddlewares ?? []),
	]);
	if (middlewares.length) target.globalMiddlewares = middlewares as never;
	else delete target.globalMiddlewares;
}

function collectActiveRegistryGlobalMiddlewares(registry: PluginRuntimeRegistry) {
	const additions = [
		...registry.globalMiddlewares,
		...registry.middlewares.filter(contribution => contribution.global),
	];
	const active = new Map<string, GlobalMiddlewareNameContribution>();
	const mutations = orderedPluginContributions([
		...additions.map(contribution => ({ ...contribution, kind: 'add' as const })),
		...registry.middlewareRemovals.map(contribution => ({ ...contribution, kind: 'remove' as const })),
	]);
	for (const mutation of mutations) {
		if (mutation.kind === 'remove') {
			for (const name of mutation.names) active.delete(name);
			continue;
		}
		active.set(mutation.name, mutation);
	}
	return [...active.values()];
}

type GlobalMiddlewareNameContribution = PluginOrderedContribution & { name: string };

function uniqueMiddlewareNames(middlewares: readonly unknown[]) {
	const names: string[] = [];
	const seen = new Set<string>();
	for (const middleware of middlewares) {
		const name = String(middleware);
		if (seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	return names;
}

function suppressesDefault(flag: boolean | readonly string[] | undefined, key: string) {
	return flag === true || (Array.isArray(flag) && flag.includes(key));
}

function composeDefaults(
	target: object | undefined,
	defaults: object | undefined,
	contributions: readonly PluginDefaultsContribution[],
	userDefaults: object | undefined,
	keys: readonly string[],
) {
	if (!target) return;

	const ordered = orderedPluginContributions(contributions);
	for (const key of keys) {
		const additive = ordered.map(contribution => contribution.hooks?.[key]).filter(isFunction);
		const userHook = (userDefaults as Record<string, unknown> | undefined)?.[key];

		if (!additive.length && typeof userHook !== 'function') continue;

		const suppressed = contributions.some(
			contribution => isFunction(contribution.hooks?.[key]) && suppressesDefault(contribution.suppressDefault, key),
		);
		const fallbackHook = (defaults as Record<string, unknown> | undefined)?.[key];
		const base = isFunction(userHook) ? userHook : !suppressed && isFunction(fallbackHook) ? fallbackHook : undefined;
		const hooks = base ? [...additive, base] : additive;
		if (hooks.length) (target as Record<string, unknown>)[key] = composeHooks(hooks);
	}
}

function composeCommandProps(
	target: SeyfertCommandDefaults | undefined,
	defaults: SeyfertCommandDefaults | undefined,
	contributions: readonly PluginDefaultsContribution[],
	userDefaults: SeyfertCommandDefaults | undefined,
) {
	if (!target) return;
	const pluginProps = contributions
		.map(contribution => contribution.hooks?.props)
		.filter((props): props is Record<string, unknown> => isPlainObject(props));
	const merged = MergeOptions<Record<string, unknown>>(
		{},
		isPlainObject(defaults?.props) ? defaults.props : {},
		...pluginProps,
		isPlainObject(userDefaults?.props) ? userDefaults.props : {},
	);
	if (Object.keys(merged).length) target.props = merged as SeyfertCommandDefaults['props'];
}

function composeHooks(hooks: readonly AnyFunction[]) {
	return async (...args: unknown[]) => {
		for (const hook of hooks) await hook(...args);
	};
}

function collectPluginDefaultContributions(
	options: readonly PluginOptionContribution[],
	contributions: readonly PluginDefaultsContribution[],
	kind: PluginDefaultsContribution['kind'],
) {
	return [
		...options.flatMap(contribution => {
			const hooks = contribution.fragment[kind]?.defaults;
			if (!hooks) return [];
			return [
				{
					record: contribution.record,
					kind,
					hooks: hooks as Record<string, unknown>,
					scope: contribution.scope,
					order: contribution.order,
					sequence: contribution.sequence,
				} satisfies PluginDefaultsContribution,
			];
		}),
		...contributions.filter(contribution => contribution.kind === kind),
	];
}

function isFunction(value: unknown): value is AnyFunction {
	return typeof value === 'function';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}
