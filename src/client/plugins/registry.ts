import type { MiddlewareContext } from '../../commands';
import { registerMiddlewareStages } from '../../commands/applications/middlewares';
import { isPromiseLike } from '../../common/it/utils';
import type { Awaitable } from '../../common/types/util';
import { GatewayIntentBits } from '../../types';
import type { BaseClient, BaseClientOptions } from '../base';
import { createPluginApi } from './api';
import { createPluginConflictError, recordConflictError, wrapRecordError } from './errors';
import {
	nextPluginContributionSequence,
	orderedPluginContributions,
	type PluginOrderedContribution,
	type PluginOrderSequence,
} from './order';
import type {
	AnySeyfertPlugin,
	PluginAutocompleteWrapper,
	PluginCacheResourceConstructor,
	PluginCommandLoadable,
	PluginCommandObserver,
	PluginComponentLoadable,
	PluginContextInteraction,
	PluginDiagnosticCode,
	PluginDiagnosticMessage,
	PluginDiagnosticSeverity,
	PluginDiagnostics,
	PluginEventErrorHandler,
	PluginGatewayDispatchInterceptor,
	PluginGatewaySendPayloadWrapper,
	PluginHandlerCreator,
	PluginHandlerKind,
	PluginIntentResolvable,
	PluginLifecycleStatus,
	PluginMiddlewareWrapper,
	PluginModalLoadable,
	PluginRequirement,
	PluginRequirementDiagnostic,
	PluginRequirementInput,
	PluginRestObserver,
	ResolvedPluginList,
	SeyfertPluginOptions,
} from './types';

export interface PluginRuntimeRecord {
	plugin: AnySeyfertPlugin;
	identity: string;
	index: number;
	imports: readonly AnySeyfertPlugin[];
	clientKeys: readonly string[];
	ctxKeys: readonly string[];
	optionFragments: PluginOptionContribution[];
	status: PluginLifecycleStatus;
}

export type PluginEventContributionScope = 'register' | 'setup' | 'teardown';

/** A contribution owned by a plugin record and released according to the phase that added it. */
export interface PluginScopedContribution {
	record: PluginRuntimeRecord;
	scope: PluginEventContributionScope;
}

/** An ordered contribution that can also be mutated against existing registrations. */
export interface PluginMutationContribution extends PluginScopedContribution, PluginOrderedContribution {}

/**
 * A runtime listener. Register-phase listeners stay registered and are only toggled between
 * setup and teardown; setup-phase listeners are dropped on teardown.
 */
export interface PluginListenerContribution extends PluginMutationContribution {
	active: boolean;
}

export interface PluginCommandContribution extends PluginMutationContribution {
	commands: readonly PluginCommandLoadable[];
	override: boolean;
	guilds?: readonly string[];
}

export interface PluginCommandRemovalContribution extends PluginMutationContribution {
	names: readonly string[];
}

export interface PluginComponentContribution extends PluginMutationContribution {
	components: readonly PluginComponentLoadable[];
	override: boolean;
}

export interface PluginComponentRemovalContribution extends PluginMutationContribution {
	customIds: readonly string[];
}

export interface PluginModalContribution extends PluginMutationContribution {
	modals: readonly PluginModalLoadable[];
	override: boolean;
}

export interface PluginModalRemovalContribution extends PluginMutationContribution {
	customIds: readonly string[];
}

export interface PluginEventContribution extends PluginListenerContribution {
	name: string;
	handler: (...args: unknown[]) => unknown;
	once?: boolean;
	fired?: boolean;
}

export interface PluginAnyEventContribution extends PluginListenerContribution {
	handler: (name: string, ...args: unknown[]) => unknown;
}

export interface PluginEventErrorContribution extends PluginListenerContribution {
	handler: PluginEventErrorHandler;
}

export interface PluginMiddlewareContribution extends PluginMutationContribution {
	name: string;
	middleware: MiddlewareContext;
	global: boolean;
	override: boolean;
}

export interface PluginMiddlewareRemovalContribution extends PluginMutationContribution {
	names: readonly string[];
}

export interface PluginGlobalMiddlewareContribution extends PluginOrderedContribution {
	record: PluginRuntimeRecord;
	name: string;
}

export interface PluginInstalledMiddleware {
	middleware: MiddlewareContext;
	owner: PluginRuntimeRecord;
}

export interface PluginOptionContribution extends PluginMutationContribution {
	fragment: SeyfertPluginOptions;
}

export interface PluginOptionSources {
	defaults: BaseClientOptions;
	pluginOptions: PluginOptionContribution[];
	userOptions: SeyfertPluginOptions;
}

export interface PluginSharedContribution extends PluginScopedContribution {
	factory: (client: BaseClient) => unknown;
	dispose?: (value: unknown) => Awaitable<void>;
}

export interface PluginSharedMutation extends PluginScopedContribution {
	name: string;
	previous?: PluginSharedContribution;
	previousOwner?: PluginRuntimeRecord;
}

export interface PluginLangContribution extends PluginMutationContribution {
	locale: string;
	prefix: string;
	values: Record<string, unknown>;
}

export interface PluginGatewayIntentContribution extends PluginScopedContribution {
	intents: readonly number[];
}

export interface PluginMiddlewareWrapperContribution extends PluginListenerContribution {
	wrapper: PluginMiddlewareWrapper;
}

export interface PluginAutocompleteWrapperContribution extends PluginMutationContribution {
	wrapper: PluginAutocompleteWrapper;
}

export interface PluginGatewaySendPayloadWrapperContribution extends PluginMutationContribution {
	wrapper: PluginGatewaySendPayloadWrapper;
}

export interface PluginGatewayDispatchInterceptorContribution extends PluginMutationContribution {
	interceptor: PluginGatewayDispatchInterceptor;
}

export interface PluginRestObserverContribution extends PluginListenerContribution {
	observer: PluginRestObserver;
}

export interface PluginHookContribution extends PluginListenerContribution {
	name: string;
	handler: (...args: unknown[]) => Awaitable<unknown>;
}

export interface PluginCacheResourceContribution extends PluginMutationContribution {
	name: string;
	resource: PluginCacheResourceConstructor;
	onPacket?: (
		event: import('../../types').GatewayDispatchPayload,
		cache: import('../../cache').Cache,
	) => Awaitable<void>;
}

export interface PluginCommandObserverContribution extends PluginListenerContribution {
	observer: PluginCommandObserver;
}

export interface PluginDefaultsContribution extends PluginMutationContribution {
	kind: 'commands' | 'components' | 'modals';
	hooks: Record<string, unknown> | undefined;
	suppressDefault?: boolean | readonly string[];
}

export interface PluginHandlerCreatorContribution extends PluginMutationContribution {
	creator: PluginHandlerCreator;
	kinds?: readonly PluginHandlerKind[];
}

export interface PluginHandlerTransformerContribution extends PluginMutationContribution {
	// Registrations may narrow their callback by `kinds`; the pipeline restores that relation before invocation.
	transformer: (...args: never[]) => unknown;
	kinds?: readonly PluginHandlerKind[];
}

export interface PluginRequirementContribution extends PluginRequirementDiagnostic {
	record: PluginRuntimeRecord;
}

export interface PluginRuntimeRegistry extends PluginOrderSequence {
	plugins: ResolvedPluginList;
	records: readonly PluginRuntimeRecord[];
	commands: PluginCommandContribution[];
	commandRemovals: PluginCommandRemovalContribution[];
	components: PluginComponentContribution[];
	componentRemovals: PluginComponentRemovalContribution[];
	modals: PluginModalContribution[];
	modalRemovals: PluginModalRemovalContribution[];
	events: PluginEventContribution[];
	anyEvents: PluginAnyEventContribution[];
	eventErrors: PluginEventErrorContribution[];
	middlewares: PluginMiddlewareContribution[];
	middlewareRemovals: PluginMiddlewareRemovalContribution[];
	globalMiddlewares: PluginGlobalMiddlewareContribution[];
	optionSources?: PluginOptionSources;
	installedMiddlewares: Map<string, PluginInstalledMiddleware>;
	contributionMutationDiagnostics: Set<string>;
	middlewareWrappers: PluginMiddlewareWrapperContribution[];
	autocompleteWrappers: PluginAutocompleteWrapperContribution[];
	gatewayIntents: PluginGatewayIntentContribution[];
	gatewaySendPayloadWrappers: PluginGatewaySendPayloadWrapperContribution[];
	gatewayDispatchInterceptors: PluginGatewayDispatchInterceptorContribution[];
	restObservers: PluginRestObserverContribution[];
	hooks: PluginHookContribution[];
	cacheResources: PluginCacheResourceContribution[];
	commandObservers: PluginCommandObserverContribution[];
	pluginDefaults: PluginDefaultsContribution[];
	handlerCreators: PluginHandlerCreatorContribution[];
	handlerTransformers: PluginHandlerTransformerContribution[];
	shared: Map<string, PluginSharedContribution>;
	sharedOwners: Map<string, PluginRuntimeRecord>;
	sharedMutations: PluginSharedMutation[];
	sharedDisposals: Promise<unknown | undefined>[];
	langs: PluginLangContribution[];
	diagnostics: PluginDiagnosticMessage[];
	requirements: PluginRequirementContribution[];
	client?: BaseClient;
}

export function createPluginRuntimeRegistry(plugins: readonly AnySeyfertPlugin[] = []): PluginRuntimeRegistry {
	const ordered = resolvePluginOrder(plugins);
	const records = ordered.map(createPluginRecord);
	assertSafePluginIdentities(records);
	assertSafeStaticKeys(records, 'clientKeys', 'client');
	assertSafeStaticKeys(records, 'ctxKeys', 'ctx');
	assertUniqueStaticKeys(records, 'clientKeys', 'client');
	assertUniqueStaticKeys(records, 'ctxKeys', 'ctx');

	const resolved = ordered.slice() as unknown as ResolvedPluginList;
	const registry: PluginRuntimeRegistry = {
		plugins: resolved,
		records,
		commands: [],
		components: [],
		modals: [],
		events: [],
		anyEvents: [],
		eventErrors: [],
		middlewares: [],
		globalMiddlewares: [],
		installedMiddlewares: new Map(),
		contributionMutationDiagnostics: new Set(),
		middlewareWrappers: [],
		autocompleteWrappers: [],
		gatewayIntents: [],
		gatewaySendPayloadWrappers: [],
		gatewayDispatchInterceptors: [],
		restObservers: [],
		hooks: [],
		cacheResources: [],
		shared: new Map(),
		sharedOwners: new Map(),
		sharedMutations: [],
		sharedDisposals: [],
		langs: [],
		diagnostics: [],
		requirements: [],
		nextContributionSequence: 0,
		commandRemovals: [],
		componentRemovals: [],
		modalRemovals: [],
		middlewareRemovals: [],
		commandObservers: [],
		pluginDefaults: [],
		handlerCreators: [],
		handlerTransformers: [],
	};
	addStaticKeyMultiInstanceDiagnostics(registry);
	validatePluginRequirements(registry, 'plugin');

	Object.defineProperties(resolved, {
		resolved: {
			value: Object.freeze(ordered.slice()),
		},
		diagnostics: {
			get: () => createPluginDiagnostics(registry),
		},
	});
	Object.freeze(resolved);

	return registry;
}

export function runPluginRegister(record: PluginRuntimeRecord, registry: PluginRuntimeRegistry) {
	try {
		const result = record.plugin.register?.(createPluginApi(record, registry));
		if (isPromiseLike(result)) {
			Promise.resolve(result).catch(() => undefined);
			throw recordConflictError(record, 'register', 'register(api) must be synchronous.');
		}
	} catch (error) {
		throw wrapRecordError(record, 'register', error);
	}
}

export function createPluginRecord(plugin: AnySeyfertPlugin, index: number): PluginRuntimeRecord {
	return {
		plugin,
		identity: pluginIdentity(plugin),
		index,
		imports: plugin.imports ?? [],
		clientKeys: Object.keys(plugin.client ?? {}),
		ctxKeys: Object.keys(plugin.ctx ?? {}),
		optionFragments: [],
		status: 'registered',
	};
}

export function bindPluginClient(registry: PluginRuntimeRegistry, client: BaseClient) {
	registry.client = client;
}

/** Detaches one contribution; used by the disposers returned from the plugin API. */
export function detachPluginContribution<T>(contributions: T[], contribution: T) {
	const index = contributions.indexOf(contribution);
	if (index !== -1) contributions.splice(index, 1);
}

function listenerContributions(registry: PluginRuntimeRegistry): PluginListenerContribution[][] {
	return [
		registry.events,
		registry.anyEvents,
		registry.eventErrors,
		registry.middlewareWrappers,
		registry.commandObservers,
		registry.restObservers,
		registry.hooks,
	];
}

function mutationContributions(registry: PluginRuntimeRegistry): PluginScopedContribution[][] {
	return [
		registry.commands,
		registry.commandRemovals,
		registry.components,
		registry.componentRemovals,
		registry.modals,
		registry.modalRemovals,
		registry.handlerCreators,
		registry.handlerTransformers,
		registry.autocompleteWrappers,
		registry.gatewaySendPayloadWrappers,
		registry.gatewayDispatchInterceptors,
		registry.gatewayIntents,
		registry.pluginDefaults,
		registry.middlewares,
		registry.middlewareRemovals,
		registry.langs,
		registry.cacheResources,
	];
}

export function activatePluginEventListeners(registry: PluginRuntimeRegistry, record: PluginRuntimeRecord) {
	for (const contributions of listenerContributions(registry)) {
		for (const contribution of contributions) {
			if (contribution.record === record && contribution.scope === 'register') contribution.active = true;
		}
	}
}

export function cleanupPluginEventListeners(registry: PluginRuntimeRegistry, record: PluginRuntimeRecord) {
	for (const contributions of listenerContributions(registry)) {
		for (let index = contributions.length - 1; index >= 0; index--) {
			const contribution = contributions[index]!;
			if (contribution.record !== record) continue;
			if (contribution.scope === 'setup') contributions.splice(index, 1);
			else contribution.active = false;
		}
	}
}

/** Drops contributions added after register; register-phase contributions survive a restart. */
export function cleanupPluginDynamicContributionMutations(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
) {
	const lists: PluginScopedContribution[][] = [...mutationContributions(registry), record.optionFragments];
	if (registry.optionSources) lists.push(registry.optionSources.pluginOptions);
	for (const contributions of lists) {
		for (let index = contributions.length - 1; index >= 0; index--) {
			const contribution = contributions[index]!;
			if (contribution.record === record && contribution.scope !== 'register') contributions.splice(index, 1);
		}
	}
}

export function hasPluginRequirement(registry: PluginRuntimeRegistry, req: PluginRequirement) {
	if (req.startsWith('plugin:')) {
		const identity = req.slice('plugin:'.length);
		return registry.records.some(record => record.identity === identity);
	}
	return false;
}

export function pluginIdentity(plugin: Pick<AnySeyfertPlugin, 'name' | 'instanceId'>) {
	return plugin.instanceId ? `${plugin.name}#${plugin.instanceId}` : plugin.name;
}

export function resolvePluginIntents(registry: PluginRuntimeRegistry, base: number) {
	return registry.gatewayIntents.reduce(
		(intents, contribution) => contribution.intents.reduce((current, intent) => current | intent, intents),
		base,
	);
}

export function addPluginGlobalMiddlewares(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
	names: readonly string[],
) {
	for (const name of names) {
		registry.globalMiddlewares.push({
			record,
			name,
			sequence: nextPluginContributionSequence(registry),
		});
	}
}

export function addPluginOptionFragment(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
	fragment: SeyfertPluginOptions,
	scope: PluginEventContributionScope,
) {
	const contribution = {
		record,
		fragment: clonePluginOptions(fragment),
		sequence: nextPluginContributionSequence(registry),
		scope,
	};
	record.optionFragments.push(contribution);
	registry.optionSources?.pluginOptions.push(contribution);
}

export function addPluginDiagnostic(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
	diagnostic: {
		message: string;
		phase: string;
		severity: PluginDiagnosticSeverity;
		code?: PluginDiagnosticCode;
		data?: Record<string, unknown>;
	},
) {
	registry.diagnostics.push({
		plugin: record.plugin.name,
		instanceId: record.plugin.instanceId,
		index: record.index,
		...diagnostic,
	});
}

export function clonePluginOptions<T>(value: T): T {
	return clonePlainValue(value) as T;
}

export function readonlyPluginOptions<T extends object>(value: T): Readonly<T> {
	return deepFreezePlain(clonePlainValue(value)) as Readonly<T>;
}

export function assertSafePluginResourceName(
	record: PluginRuntimeRecord,
	phase: string,
	name: string,
	reserved: ReadonlySet<string>,
) {
	if (!isSafePluginKey(name) || reserved.has(name)) {
		throw recordConflictError(record, phase, `Plugin key "${name}" is reserved or unsafe.`);
	}
}

export function assertCanMutatePluginContribution(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
	action: 'override' | 'remove',
	kind: string,
	name: string,
	owner: PluginRuntimeRecord | undefined,
	phase: string,
) {
	if (!owner) {
		throw recordConflictError(
			record,
			phase,
			`${capitalize(kind)} "${name}" is already registered outside the plugin registry and cannot be ${action}d by a plugin.`,
		);
	}
	if (owner === record) return;
	if (hasSatisfiedPluginRequirement(registry, record, owner)) return;
	throw recordConflictError(
		record,
		phase,
		`${capitalize(kind)} "${name}" is owned by plugin "${owner.identity}"; ${action} requires plugin "${owner.identity}".`,
	);
}

/** Checks that a plugin may override or remove an entry, then records the mutation once. */
export function authorizePluginMutation(
	registry: PluginRuntimeRegistry,
	contribution: PluginOrderedContribution & { record: PluginRuntimeRecord },
	action: 'override' | 'remove',
	kind: string,
	name: string,
	owner: PluginRuntimeRecord | undefined,
	phase: string,
) {
	assertCanMutatePluginContribution(registry, contribution.record, action, kind, name, owner, phase);
	recordContributionMutationDiagnostic(registry, contribution, action, kind, name, owner, phase);
}

export function recordContributionMutationDiagnostic(
	registry: PluginRuntimeRegistry,
	contribution: PluginOrderedContribution & { record: PluginRuntimeRecord },
	action: 'override' | 'remove',
	kind: string,
	name: string,
	owner: PluginRuntimeRecord | undefined,
	phase: string,
) {
	const key = [
		contribution.sequence,
		action,
		kind,
		name,
		owner?.identity ?? 'external',
		contribution.record.identity,
	].join(':');
	if (registry.contributionMutationDiagnostics.has(key)) return;
	registry.contributionMutationDiagnostics.add(key);
	addPluginDiagnostic(registry, contribution.record, {
		phase,
		severity: 'info',
		code: action === 'override' ? 'contribution-override' : 'contribution-removed',
		message: `Plugin "${contribution.record.plugin.name}" ${action}d ${kind} "${name}".`,
		data: {
			kind,
			name,
			owner: owner?.identity,
		},
	});
}

function addStaticKeyMultiInstanceDiagnostics(registry: PluginRuntimeRegistry) {
	for (const record of registry.records) {
		const instanceId = record.plugin.instanceId;
		if (!instanceId) continue;

		const clientKeys = record.clientKeys.filter(key => !key.includes(instanceId));
		const ctxKeys = record.ctxKeys.filter(key => !key.includes(instanceId));
		const middlewareKeys = Object.keys(record.plugin.middlewares ?? {}).filter(key => !key.includes(instanceId));
		const globalMiddlewares = (record.plugin.globalMiddlewares ?? [])
			.map(String)
			.filter(key => !key.includes(instanceId));
		if (!(clientKeys.length || ctxKeys.length || middlewareKeys.length || globalMiddlewares.length)) continue;

		addPluginDiagnostic(registry, record, {
			phase: 'resolve',
			severity: 'warn',
			code: 'static-keys-multi-instance',
			message: `Plugin "${record.identity}" declares static keys that do not include instanceId "${instanceId}".`,
			data: {
				instanceId,
				clientKeys,
				ctxKeys,
				middlewareKeys,
				globalMiddlewares,
			},
		});
	}
}

function assertSafePluginIdentities(records: readonly PluginRuntimeRecord[]) {
	for (const record of records) {
		assertSafePluginResourceName(record, 'resolve', record.plugin.name, emptyReservedKeys);
		if (record.plugin.instanceId) {
			assertSafePluginResourceName(record, 'resolve', record.plugin.instanceId, emptyReservedKeys);
		}
	}
}

function assertSafeStaticKeys(
	records: readonly PluginRuntimeRecord[],
	key: 'clientKeys' | 'ctxKeys',
	phase: 'client' | 'ctx',
) {
	const reserved = phase === 'ctx' ? reservedContextKeys : emptyReservedKeys;
	for (const record of records) {
		for (const value of record[key]) {
			assertSafePluginResourceName(record, `${phase}.${value}`, value, reserved);
		}
	}
}

export function createPluginContextFragment(
	record: PluginRuntimeRecord,
	registry: PluginRuntimeRegistry,
): SeyfertPluginOptions | undefined {
	const map = record.plugin.ctx;
	if (!map) return undefined;

	return {
		context(interaction: PluginContextInteraction) {
			if (!registry.client) {
				throw recordConflictError(record, 'ctx', 'Plugin context used before client bind.');
			}
			const context: Record<string, unknown> = {};
			for (const [key, factory] of Object.entries(map)) {
				try {
					context[key] = factory(interaction, registry.client);
				} catch (error) {
					throw wrapRecordError(record, `ctx.${key}`, error);
				}
			}
			return context;
		},
	};
}

export function installPluginClientMaps(client: BaseClient, registry: PluginRuntimeRegistry) {
	const claimed = new Map<string, PluginRuntimeRecord>();

	for (const record of registry.records) {
		for (const [key, factory] of Object.entries(record.plugin.client ?? {})) {
			if (key in client) {
				throw recordConflictError(record, `client.${key}`, `Client key "${key}" is reserved or already exists.`);
			}
			const owner = claimed.get(key);
			if (owner) {
				throw recordConflictError(
					record,
					`client.${key}`,
					`Client key "${key}" is already claimed by plugin "${owner.plugin.name}".`,
				);
			}
			claimed.set(key, record);
			try {
				Object.defineProperty(client, key, {
					configurable: true,
					enumerable: true,
					value: factory(client),
					writable: false,
				});
			} catch (error) {
				throw wrapRecordError(record, `client.${key}`, error);
			}
		}
	}
}

export function installPluginMiddlewares(client: BaseClient, registry: PluginRuntimeRegistry) {
	const declared = registry.records.flatMap(record =>
		Object.entries(record.plugin.middlewares ?? {}).map(([name, middleware]) => ({
			record,
			name,
			middleware: middleware as MiddlewareContext,
			global: (record.plugin.globalMiddlewares ?? []).includes(name as never),
			override: false,
			scope: 'register' as const,
			sequence: record.index - registry.records.length,
		})),
	);
	const mutations = orderedPluginContributions([
		...declared.map(contribution => ({ ...contribution, kind: 'add' as const })),
		...registry.middlewares.map(contribution => ({ ...contribution, kind: 'add' as const })),
		...registry.middlewareRemovals.map(contribution => ({ ...contribution, kind: 'remove' as const })),
	]);
	if (!mutations.length && !registry.installedMiddlewares.size) return;
	const middlewares = new Map<string, { middleware: MiddlewareContext; owner?: PluginRuntimeRecord }>();
	for (const [name, middleware] of Object.entries(client.middlewares ?? {})) {
		const installed = registry.installedMiddlewares.get(name);
		if (installed?.middleware === middleware) continue;
		middlewares.set(name, { middleware });
	}

	for (const contribution of mutations) {
		if (contribution.kind === 'remove') {
			for (const name of contribution.names) {
				const existing = middlewares.get(name);
				if (!existing) continue;
				authorizePluginMutation(
					registry,
					contribution,
					'remove',
					'middleware',
					name,
					existing.owner,
					`middlewares.${name}`,
				);
				middlewares.delete(name);
			}
			continue;
		}
		const existing = middlewares.get(contribution.name);
		if (existing && !contribution.override) {
			throw recordConflictError(
				contribution.record,
				`middlewares.${contribution.name}`,
				`Middleware "${contribution.name}" is already registered.`,
			);
		}
		if (existing) {
			authorizePluginMutation(
				registry,
				contribution,
				'override',
				'middleware',
				contribution.name,
				existing.owner,
				`middlewares.${contribution.name}`,
			);
		}
		middlewares.set(contribution.name, { middleware: contribution.middleware, owner: contribution.record });
	}

	registry.installedMiddlewares = new Map(
		[...middlewares]
			.filter((entry): entry is [string, PluginInstalledMiddleware] => !!entry[1].owner)
			.map(([name, contribution]) => [name, { middleware: contribution.middleware, owner: contribution.owner }]),
	);
	client.middlewares = Object.fromEntries(
		[...middlewares].map(([name, contribution]) => [name, contribution.middleware]),
	);
	registerMiddlewareStages(
		client,
		Object.fromEntries([...registry.installedMiddlewares].map(([name, { middleware }]) => [name, middleware])),
	);
}

function resolvePluginOrder(plugins: readonly AnySeyfertPlugin[]) {
	const ordered: AnySeyfertPlugin[] = [];
	const seen = new Set<AnySeyfertPlugin>();
	const visiting = new Set<AnySeyfertPlugin>();
	const identities = new Map<string, AnySeyfertPlugin>();

	const visit = (plugin: AnySeyfertPlugin, chain: readonly string[], index: number) => {
		if (!plugin.name) {
			throw createPluginConflictError('<anonymous>', 'resolve', index, 'Seyfert plugins must have a name.');
		}
		const identity = pluginIdentity(plugin);
		const existing = identities.get(identity);
		if (existing && existing !== plugin) {
			const duplicateMessage = plugin.instanceId
				? `Duplicate plugin identity "${identity}".`
				: `Duplicate plugin name "${plugin.name}". Use instanceId to register multiple instances of the same plugin.`;
			throw createPluginConflictError(plugin.name, 'resolve', ordered.length, duplicateMessage, plugin.instanceId);
		}
		identities.set(identity, plugin);
		if (seen.has(plugin)) return;
		if (visiting.has(plugin)) {
			throw createPluginConflictError(
				plugin.name,
				'resolve',
				ordered.length,
				`Circular plugin import detected: ${[...chain, identity].join(' -> ')}.`,
				plugin.instanceId,
			);
		}

		visiting.add(plugin);
		for (const imported of plugin.imports ?? []) visit(imported, [...chain, identity], ordered.length);
		visiting.delete(plugin);
		seen.add(plugin);
		ordered.push(plugin);
	};

	for (const [index, plugin] of plugins.entries()) visit(plugin, [], index);

	return ordered;
}

function assertUniqueStaticKeys(
	records: readonly PluginRuntimeRecord[],
	key: 'clientKeys' | 'ctxKeys',
	phase: 'client' | 'ctx',
) {
	const owners = new Map<string, PluginRuntimeRecord>();
	for (const record of records) {
		for (const value of record[key]) {
			const owner = owners.get(value);
			if (owner) {
				throw recordConflictError(
					record,
					`${phase}.${value}`,
					`${phase} key "${value}" is already claimed by plugin "${owner.plugin.name}".`,
				);
			}
			owners.set(value, record);
		}
	}
}

const pluginDiagnosticsListLimit = 50;

function snapshotDiagnosticList<T>(values: readonly T[], truncated: Record<string, number>, key: string): readonly T[] {
	if (values.length > pluginDiagnosticsListLimit) truncated[key] = values.length - pluginDiagnosticsListLimit;
	return Object.freeze(values.slice(0, pluginDiagnosticsListLimit));
}

function createPluginDiagnostics(registry: PluginRuntimeRegistry): readonly PluginDiagnostics[] {
	return Object.freeze(
		registry.records.map(record => {
			const truncated: Record<string, number> = {};
			const owned = <T extends { record: PluginRuntimeRecord }>(contributions: Iterable<T>) =>
				[...contributions].filter(contribution => contribution.record === record);
			const count = (contributions: readonly { record: PluginRuntimeRecord }[]) => owned(contributions).length;
			const list = <T>(key: string, values: readonly T[]) => snapshotDiagnosticList(values, truncated, key);

			const requirements = owned(registry.requirements).map(
				({ kind, req, range, resolvedVersion, optional, satisfied }) =>
					Object.freeze({ kind, req, range, resolvedVersion, optional, satisfied }),
			);
			const messages = registry.diagnostics
				.filter(message => message.index === record.index)
				.map(message =>
					Object.freeze({
						...message,
						data: message.data ? Object.freeze({ ...message.data }) : undefined,
					}),
				);

			return Object.freeze({
				name: record.plugin.name,
				instanceId: record.plugin.instanceId,
				index: record.index,
				status: record.status,
				imports: list('imports', record.imports.map(pluginIdentity)),
				clientKeys: list('clientKeys', record.clientKeys),
				ctxKeys: list('ctxKeys', record.ctxKeys),
				commands: owned(registry.commands).flatMap(c => c.commands).length,
				components: owned(registry.components).flatMap(c => c.components).length,
				modals: owned(registry.modals).flatMap(c => c.modals).length,
				events: list(
					'events',
					owned(registry.events).map(c => c.name),
				),
				anyEvents: count(registry.anyEvents),
				eventErrors: count(registry.eventErrors),
				middlewares: list(
					'middlewares',
					owned(registry.middlewares)
						.map(c => c.name)
						.concat(Object.keys(record.plugin.middlewares ?? {})),
				),
				middlewareWrappers: count(registry.middlewareWrappers),
				autocompleteWrappers: count(registry.autocompleteWrappers),
				gatewayIntents: count(registry.gatewayIntents),
				gatewaySendPayloadWrappers: count(registry.gatewaySendPayloadWrappers),
				gatewayDispatchInterceptors: count(registry.gatewayDispatchInterceptors),
				requirements: list('requirements', requirements),
				shared: list(
					'shared',
					[...registry.shared].filter(([, c]) => c.record === record).map(([name]) => name),
				),
				cacheResources: list(
					'cacheResources',
					owned(registry.cacheResources).map(c => c.name),
				),
				langs: list(
					'langs',
					owned(registry.langs).map(c => `${c.locale}:${c.prefix}`),
				),
				hooks: list(
					'hooks',
					owned(registry.hooks).map(c => c.name),
				),
				restObservers: count(registry.restObservers),
				commandObservers: count(registry.commandObservers),
				handlerCreators: count(registry.handlerCreators),
				handlerTransformers: count(registry.handlerTransformers),
				messages: list('messages', messages),
				truncated: Object.keys(truncated).length ? Object.freeze({ ...truncated }) : undefined,
			});
		}),
	);
}

export function resolveGatewayIntent(intent: PluginIntentResolvable): number | undefined {
	if (typeof intent !== 'string') return intent;
	const value = GatewayIntentBits[intent];
	return typeof value === 'number' ? value : undefined;
}

export function unknownGatewayIntentBits(intent: PluginIntentResolvable): number {
	if (typeof intent !== 'number') return 0;
	return intent & ~knownGatewayIntentMask;
}

function normalizeRequirement(input: PluginRequirementInput, record: PluginRuntimeRecord): PluginRequirementDiagnostic {
	if (typeof input === 'string') return { kind: 'plugin', req: input, optional: false, satisfied: false };
	if ('capability' in input && 'req' in input && input.req !== undefined) {
		throw recordConflictError(
			record,
			'requires',
			'Plugin requirement objects must use either "req" or "capability", not both.',
		);
	}
	const capability = 'capability' in input ? input.capability : undefined;
	if (capability) {
		return {
			kind: 'capability',
			req: capability.name,
			optional: input.optional === true,
			satisfied: false,
		};
	}
	if (!input.req) {
		throw recordConflictError(record, 'requires', 'Plugin requirement objects must include "req" or "capability".');
	}
	return {
		kind: 'plugin',
		req: input.req,
		range: input.range,
		optional: input.optional === true,
		satisfied: false,
	};
}

export function validatePluginRequirements(
	registry: PluginRuntimeRegistry,
	kind: 'plugin' | 'capability' | 'all' = 'all',
) {
	for (const record of registry.records) {
		for (const input of record.plugin.requires ?? []) {
			const requirement = normalizeRequirement(input, record);
			if (kind !== 'all' && requirement.kind !== kind) continue;
			resolveRequirement(registry, requirement);
			registry.requirements.push({ record, ...requirement });
			if (requirement.satisfied) {
				const target = requiredPluginRecord(registry, requirement);
				if (target && target.index > record.index) {
					addPluginDiagnostic(registry, record, {
						phase: 'requires',
						severity: 'warn',
						code: 'requires-unordered',
						message: `Plugin requirement "${requirement.req}" is ordered after "${record.identity}". Add it to imports when mutating its contributions.`,
						data: requirementDiagnosticData(requirement),
					});
				}
				continue;
			}
			if (requirement.optional) {
				addPluginDiagnostic(registry, record, {
					phase: 'requires',
					severity: 'warn',
					code: 'missing-optional-requirement',
					message: requirementMessage(requirement, true),
					data: requirementDiagnosticData(requirement),
				});
				continue;
			}
			throw recordConflictError(record, 'requires', requirementMessage(requirement, false));
		}
	}
}

function resolveRequirement(registry: PluginRuntimeRegistry, requirement: PluginRequirementDiagnostic) {
	if (requirement.kind === 'capability') {
		requirement.satisfied = registry.shared.has(requirement.req);
		return;
	}

	if (!String(requirement.req).startsWith('plugin:')) return;
	const target = requiredPluginRecord(registry, requirement);
	if (!target) return;
	const version = pluginVersion(target.plugin);
	requirement.resolvedVersion = version;
	requirement.satisfied = requirement.range ? !!version && satisfiesSemverRange(version, requirement.range) : true;
}

function requirementMessage(requirement: PluginRequirementDiagnostic, optional: boolean) {
	const kind = requirement.kind === 'capability' ? 'capability' : 'plugin';
	const subject = `${optional ? `Optional ${kind}` : capitalize(kind)} requirement "${requirement.req}"`;
	if (requirement.kind === 'plugin' && requirement.range) {
		return requirement.resolvedVersion
			? `${subject} does not satisfy range "${requirement.range}" (resolved "${requirement.resolvedVersion}").`
			: `${subject} is missing version range "${requirement.range}".`;
	}
	return `${subject} is not registered.`;
}

function requirementDiagnosticData(requirement: PluginRequirementDiagnostic): Record<string, unknown> {
	if (requirement.kind === 'capability') return { kind: requirement.kind, capability: requirement.req };
	return {
		kind: requirement.kind,
		req: requirement.req,
		range: requirement.range,
		resolvedVersion: requirement.resolvedVersion,
	};
}

function pluginVersion(plugin: AnySeyfertPlugin) {
	if (typeof plugin.version === 'string') return plugin.version;
	const meta = plugin.meta;
	if (!meta || typeof meta !== 'object' || !('version' in meta)) return undefined;
	const version = (meta as { version?: unknown }).version;
	return typeof version === 'string' ? version : undefined;
}

function requiredPluginRecord(registry: PluginRuntimeRegistry, requirement: PluginRequirementDiagnostic) {
	if (requirement.kind !== 'plugin') return undefined;
	if (!String(requirement.req).startsWith('plugin:')) return undefined;
	const identity = String(requirement.req).slice('plugin:'.length);
	return registry.records.find(record => record.identity === identity);
}

function satisfiesSemverRange(version: string, range: string) {
	const parsed = parseSemver(version);
	if (!parsed) return false;
	const trimmed = range.trim();
	if (!trimmed) return true;

	if (trimmed.startsWith('>=')) {
		const minimum = parseSemver(trimmed.slice(2).trim());
		return !!minimum && compareSemver(parsed, minimum) >= 0;
	}
	if (trimmed.startsWith('^')) {
		const minimum = parseSemver(trimmed.slice(1).trim());
		if (!minimum || compareSemver(parsed, minimum) < 0) return false;
		if (minimum.major > 0) return parsed.major === minimum.major;
		if (minimum.minor > 0) return parsed.major === 0 && parsed.minor === minimum.minor;
		return parsed.major === 0 && parsed.minor === 0 && parsed.patch === minimum.patch;
	}
	if (trimmed.startsWith('~')) {
		const minimum = parseSemver(trimmed.slice(1).trim());
		if (!minimum || compareSemver(parsed, minimum) < 0) return false;
		return parsed.major === minimum.major && parsed.minor === minimum.minor;
	}

	const exact = parseSemver(trimmed);
	return !!exact && compareSemver(parsed, exact) === 0;
}

function parseSemver(version: string) {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
	if (!match) return undefined;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
	};
}

function compareSemver(
	left: { major: number; minor: number; patch: number },
	right: { major: number; minor: number; patch: number },
) {
	return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

const knownGatewayIntentMask = Object.values(GatewayIntentBits)
	.filter((value): value is number => typeof value === 'number')
	.reduce((mask, value) => mask | value, 0);

function declaresPluginRequirement(record: PluginRuntimeRecord, owner: PluginRuntimeRecord) {
	const requirement = `plugin:${owner.identity}`;
	return (record.plugin.requires ?? []).some(input => {
		if (typeof input === 'string') return input === requirement;
		if ('req' in input) return input.req === requirement;
		return false;
	});
}

function hasSatisfiedPluginRequirement(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
	owner: PluginRuntimeRecord,
) {
	if (!declaresPluginRequirement(record, owner)) return false;
	const requirement = `plugin:${owner.identity}`;
	return registry.requirements.some(
		contribution =>
			contribution.record === record &&
			contribution.kind === 'plugin' &&
			contribution.req === requirement &&
			contribution.satisfied &&
			owner.index < record.index,
	);
}

function clonePlainValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(clonePlainValue);
	if (!isPlainObject(value)) return value;
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clonePlainValue(entry)]));
}

function deepFreezePlain<T>(value: T): T {
	if (Array.isArray(value)) {
		for (const entry of value) deepFreezePlain(entry);
		return Object.freeze(value) as T;
	}
	if (!isPlainObject(value)) return value;
	for (const entry of Object.values(value)) deepFreezePlain(entry);
	return Object.freeze(value) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function isSafePluginKey(key: string) {
	return !!key && !unsafeObjectKeys.has(key) && !(key in Object.prototype);
}

const emptyReservedKeys = new Set<string>();
const unsafeObjectKeys = new Set(['__proto__', 'constructor', 'prototype']);
const reservedContextKeys = new Set([
	'author',
	'channel',
	'channelId',
	'client',
	'command',
	'constructor',
	'guild',
	'guildId',
	'interaction',
	'me',
	'member',
	'metadata',
	'shardId',
]);

function capitalize(value: string) {
	return value[0]?.toUpperCase() + value.slice(1);
}
