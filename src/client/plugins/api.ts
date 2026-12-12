import type { MiddlewareContext } from '../../commands';
import { stageMiddleware } from '../../commands/applications/middlewares';
import type { HandleableCommand } from '../../commands/handler';
import { recordConflictError } from './errors';
import { nextPluginContributionSequence } from './order';
import {
	addPluginDiagnostic,
	addPluginOptionFragment,
	assertSafePluginResourceName,
	detachPluginContribution,
	hasPluginRequirement,
	type PluginDefaultsContribution,
	type PluginEventContributionScope,
	type PluginListenerContribution,
	type PluginMutationContribution,
	type PluginRuntimeRecord,
	type PluginRuntimeRegistry,
	resolveGatewayIntent,
	unknownGatewayIntentBits,
} from './registry';
import { addPluginShared, removePluginShared, sharedName } from './shared';
import type {
	HandleableComponent,
	HandleableModal,
	PluginCacheResourceConstructor,
	PluginCommandContributionOptions,
	PluginContributionOptions,
	PluginDisposer,
	PluginHandlerKindsFromOptions,
	PluginHandlerOptions,
	PluginHandlerTransformer,
	PluginIntentResolvable,
	PluginMiddlewareOptions,
	PluginOrderOpt,
	SeyfertPluginApi,
	SeyfertPluginOptions,
	SeyfertPluginTeardownApi,
	SharedKey,
} from './types';

type PluginSharedName = string | SharedKey<unknown, string>;

const reservedCacheResourceNames = new Set([
	'__logger__',
	'__proto__',
	'adapter',
	'adjustMemberCount',
	'applyStructureOptions',
	'bans',
	'buildCache',
	'bulkGet',
	'bulkPatch',
	'bulkSet',
	'channels',
	'configureStructures',
	'constructor',
	'emojis',
	'flush',
	'guildWrites',
	'guilds',
	'hasChannelsIntent',
	'hasDirectMessages',
	'hasGuildExpressionsIntent',
	'hasGuildMembersIntent',
	'hasGuildsIntent',
	'hasIntent',
	'hasModerationIntent',
	'hasPresenceUpdates',
	'hasRolesIntent',
	'hasVoiceStates',
	'intents',
	'members',
	'messages',
	'onPacket',
	'onPacketDefault',
	'overwrites',
	'pluginResourceNames',
	'pluginResourcePacketHandlers',
	'presences',
	'prototype',
	'queries',
	'roles',
	'stageInstances',
	'stickers',
	'structureOptions',
	'trackMemberCount',
	'withGuildWriteOrder',
	'withoutGuildWriteOrder',
	'users',
	'voiceStates',
]);
const noReservedPluginKeys = new Set<string>();
const handlerKinds = new Set(['command', 'component', 'modal', 'event']);

export function createPluginApi(
	record: PluginRuntimeRecord,
	registry: PluginRuntimeRegistry,
	scope: 'teardown',
): SeyfertPluginTeardownApi;
export function createPluginApi(
	record: PluginRuntimeRecord,
	registry: PluginRuntimeRegistry,
	scope?: Exclude<PluginEventContributionScope, 'teardown'>,
): SeyfertPluginApi;
export function createPluginApi(
	record: PluginRuntimeRecord,
	registry: PluginRuntimeRegistry,
	scope: PluginEventContributionScope = 'register',
): SeyfertPluginApi | SeyfertPluginTeardownApi {
	const assertCanMutate = (phase: string) => {
		if (scope !== 'teardown') return;
		throw recordConflictError(
			record,
			phase,
			`Plugin "${record.plugin.name}" cannot mutate plugin contributions during teardown.`,
		);
	};
	/** Appends an ordered contribution owned by this record and phase. */
	const contribute = <C extends PluginMutationContribution>(
		contributions: C[],
		phase: string,
		fields: NoInfer<Omit<C, keyof PluginMutationContribution>>,
		order?: PluginOrderOpt,
	): C => {
		assertCanMutate(phase);
		const contribution = {
			record,
			scope,
			order,
			sequence: nextPluginContributionSequence(registry),
			...fields,
		} as C;
		contributions.push(contribution);
		return contribution;
	};
	/** Appends an active listener and returns its idempotent disposer. */
	const listen = <C extends PluginListenerContribution>(
		contributions: C[],
		phase: string,
		fields: NoInfer<Omit<C, keyof PluginListenerContribution>>,
		order?: PluginOrderOpt,
	): PluginDisposer => {
		const contribution = contribute(
			contributions,
			phase,
			{ active: true, ...fields } as Omit<C, keyof PluginMutationContribution>,
			order,
		);
		return once(() => detachPluginContribution(contributions, contribution));
	};
	const addEvent: SeyfertPluginApi['events']['on'] = (name, handler, opts) =>
		listen(
			registry.events,
			`events.${String(name)}`,
			{ name: String(name), handler: handler as (...args: unknown[]) => unknown, once: opts?.once },
			opts?.order,
		);
	const addDefaults =
		(kind: PluginDefaultsContribution['kind']) =>
		(hooks: object, opts?: { suppressDefault?: boolean | readonly PropertyKey[]; order?: PluginOrderOpt }) => {
			contribute(
				registry.pluginDefaults,
				`${kind}.defaults`,
				{
					kind,
					hooks: hooks as Record<string, unknown>,
					suppressDefault: opts?.suppressDefault as boolean | readonly string[] | undefined,
				},
				opts?.order,
			);
		};
	const addIntents = (phase: string, intents: readonly PluginIntentResolvable[]) => {
		const resolved = resolvePluginIntentList(registry, record, phase, intents);
		if (resolved.length) registry.gatewayIntents.push({ record, intents: resolved, scope });
	};

	return {
		has(req) {
			return hasPluginRequirement(registry, req);
		},
		events: {
			on: addEvent,
			once(name, handler) {
				return addEvent(name, handler, { once: true });
			},
			onAny(handler, opts) {
				return listen(registry.anyEvents, 'events.onAny', { handler }, opts?.order);
			},
			onError(handler, opts) {
				return listen(registry.eventErrors, 'events.onError', { handler }, opts?.order);
			},
		},
		commands: {
			add(...args) {
				assertCanMutate('commands.add');
				const [commands, opts] = splitContributionArgs<
					InstanceType<HandleableCommand> | HandleableCommand,
					PluginCommandContributionOptions
				>(args, isCommandContributionOptions);
				if (opts?.guilds?.length) {
					addPluginDiagnostic(registry, record, {
						phase: 'commands.add',
						severity: 'info',
						code: 'command-guild-scope',
						message: `Plugin "${record.plugin.name}" registered a guild-scoped command contribution.`,
						data: { guilds: [...opts.guilds], commands: commands.length },
					});
				}
				contribute(registry.commands, 'commands.add', {
					commands,
					override: opts?.override === true,
					guilds: opts?.guilds ? [...opts.guilds] : undefined,
				});
			},
			remove(...names) {
				contribute(registry.commandRemovals, 'commands.remove', { names });
			},
			observe(observer, opts) {
				return listen(registry.commandObservers, 'commands.observe', { observer }, opts?.order);
			},
			defaults: addDefaults('commands'),
		},
		rest: {
			observe(observer, opts) {
				return listen(registry.restObservers, 'rest.observe', { observer }, opts?.order);
			},
		},
		hooks: {
			on(name, handler, opts) {
				return listen(
					registry.hooks,
					`hooks.${name}`,
					{ name, handler: handler as (...args: unknown[]) => unknown },
					opts?.order,
				);
			},
		},
		handlers: {
			construct(creator, opts) {
				assertCanMutate('handlers.construct');
				contribute(
					registry.handlerCreators,
					'handlers.construct',
					{ creator, kinds: normalizeHandlerKinds(record, opts, false) },
					opts?.order,
				);
			},
			transform<const Options extends PluginHandlerOptions | undefined = undefined>(
				transformer: PluginHandlerTransformer<PluginHandlerKindsFromOptions<Options>>,
				opts?: Options,
			) {
				assertCanMutate('handlers.transform');
				contribute(
					registry.handlerTransformers,
					'handlers.transform',
					{ transformer, kinds: normalizeHandlerKinds(record, opts) },
					opts?.order,
				);
			},
		},
		components: {
			add(...args) {
				const [components, opts] = splitContributionArgs<InstanceType<HandleableComponent> | HandleableComponent>(args);
				contribute(registry.components, 'components.add', { components, override: opts?.override === true });
			},
			remove(...customIds) {
				contribute(registry.componentRemovals, 'components.remove', { customIds });
			},
			defaults: addDefaults('components'),
		},
		modals: {
			add(...args) {
				const [modals, opts] = splitContributionArgs<InstanceType<HandleableModal> | HandleableModal>(args);
				contribute(registry.modals, 'modals.add', { modals, override: opts?.override === true });
			},
			remove(...customIds) {
				contribute(registry.modalRemovals, 'modals.remove', { customIds });
			},
			defaults: addDefaults('modals'),
		},
		middlewares: {
			add(name: string, middleware: MiddlewareContext, opts?: PluginMiddlewareOptions) {
				assertCanMutate(`middlewares.${name}`);
				assertSafePluginResourceName(record, `middlewares.${name}`, name, noReservedPluginKeys);
				contribute(
					registry.middlewares,
					`middlewares.${name}`,
					{
						name,
						middleware: stageMiddleware(middleware, opts?.stage),
						global: opts?.global === true,
						override: opts?.override === true,
					},
					opts?.order,
				);
				if (opts?.global) {
					addPluginOptionFragment(
						registry,
						record,
						{ globalMiddlewares: [name as never] } satisfies SeyfertPluginOptions,
						scope,
					);
				}
			},
			remove(...names) {
				assertCanMutate('middlewares.remove');
				for (const name of names) {
					assertSafePluginResourceName(record, `middlewares.${name}`, name, noReservedPluginKeys);
				}
				contribute(registry.middlewareRemovals, 'middlewares.remove', { names });
			},
			wrap(wrapper, opts) {
				return listen(registry.middlewareWrappers, 'middlewares.wrap', { wrapper }, opts?.order);
			},
		},
		autocomplete: {
			wrap(wrapper, opts) {
				contribute(registry.autocompleteWrappers, 'autocomplete.wrap', { wrapper }, opts?.order);
			},
		},
		gateway: {
			addIntents(...intents) {
				assertCanMutate('gateway.addIntents');
				addIntents('gateway.addIntents', intents);
			},
			wrapSendPayload(wrapper, opts) {
				contribute(registry.gatewaySendPayloadWrappers, 'gateway.wrapSendPayload', { wrapper }, opts?.order);
			},
			onDispatch(interceptor, opts) {
				const contributions = registry.gatewayDispatchInterceptors;
				const contribution = contribute(contributions, 'gateway.onDispatch', { interceptor }, opts?.order);
				return once(() => detachPluginContribution(contributions, contribution));
			},
		},
		cache: {
			resource(name: string, resource: PluginCacheResourceConstructor, opts) {
				assertCanMutate('cache.resource');
				assertSafePluginResourceName(record, 'cache.resource', name, reservedCacheResourceNames);
				const existing = registry.cacheResources.find(contribution => contribution.name === name);
				if (existing) {
					throw recordConflictError(
						record,
						'cache.resource',
						`Cache resource "${name}" is already registered by plugin "${existing.record.identity}".`,
					);
				}
				if (opts?.intents?.length) addIntents('cache.resource', opts.intents);
				contribute(registry.cacheResources, 'cache.resource', { name, resource, onPacket: opts?.onPacket });
			},
		},
		shared: {
			set(name: PluginSharedName, factory: unknown, opts?: { dispose?: (value: unknown) => unknown }) {
				const key = sharedName(name);
				assertCanMutate(`shared.${key}`);
				assertSafePluginResourceName(record, `shared.${key}`, key, noReservedPluginKeys);
				addPluginShared(registry, record, key, factory as never, scope, opts as never);
			},
			remove(...names: PluginSharedName[]) {
				assertCanMutate('shared.remove');
				const keys = names.map(sharedName);
				for (const key of keys) assertSafePluginResourceName(record, `shared.${key}`, key, noReservedPluginKeys);
				removePluginShared(registry, record, keys, scope);
			},
			has(name: PluginSharedName) {
				return registry.shared.has(sharedName(name));
			},
		},
		langs: {
			contribute(locale, values, options) {
				assertCanMutate('langs.contribute');
				if (!isValidLangPrefix(options?.prefix)) {
					throw recordConflictError(
						record,
						'langs.contribute',
						'langs.contribute locale prefix must contain at least one non-empty path segment.',
					);
				}
				contribute(registry.langs, 'langs.contribute', { locale, prefix: options.prefix, values });
			},
		},
		reload() {
			assertCanMutate('reload');
			const client = registry.client;
			if (!client) {
				throw recordConflictError(
					record,
					'reload',
					`Plugin "${record.plugin.name}" cannot reload before the client is available.`,
				);
			}
			return client.reloadPluginContributions();
		},
		diagnostics: {
			warn(message, options) {
				addPluginDiagnostic(registry, record, {
					phase: options?.phase ?? 'register',
					severity: 'warn',
					code: options?.code,
					message,
					data: options?.data,
				});
			},
		},
		options: {
			set(fragment) {
				assertCanMutate('options.set');
				addPluginOptionFragment(registry, record, fragment, scope);
			},
		},
	};
}

/** Resolves intent names/bits, reporting unknown names and unknown bits as diagnostics. */
function resolvePluginIntentList(
	registry: PluginRuntimeRegistry,
	record: PluginRuntimeRecord,
	phase: string,
	intents: readonly PluginIntentResolvable[],
) {
	const resolvedIntents: number[] = [];
	for (const intent of intents) {
		const resolved = resolveGatewayIntent(intent);
		if (resolved === undefined) {
			addPluginDiagnostic(registry, record, {
				phase,
				severity: 'warn',
				code: 'unknown-intent-bits',
				message: `Gateway intent "${String(intent)}" is unknown.`,
				data: { intent },
			});
			continue;
		}
		const unknownBits = unknownGatewayIntentBits(resolved);
		if (unknownBits) {
			addPluginDiagnostic(registry, record, {
				phase,
				severity: 'warn',
				code: 'unknown-intent-bits',
				message: `Gateway intent value "${resolved}" includes unknown bits "${unknownBits}".`,
				data: { intent: resolved, unknownBits },
			});
		}
		resolvedIntents.push(resolved);
	}
	return resolvedIntents;
}

function once(dispose: () => void) {
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		dispose();
	};
}

function normalizeHandlerKinds(record: PluginRuntimeRecord, opts: PluginHandlerOptions | undefined, allowEvent = true) {
	if (!opts?.kinds) return undefined;
	for (const kind of opts.kinds) {
		if (kind === 'event' && !allowEvent) {
			throw recordConflictError(
				record,
				'handlers.kinds',
				'Events have no construction step; use handlers.transform with kinds:["event"].',
			);
		}
		if (handlerKinds.has(kind)) continue;
		throw recordConflictError(record, 'handlers.kinds', `Handler kind "${String(kind)}" is invalid.`);
	}
	return [...opts.kinds];
}

function isValidLangPrefix(prefix: string | undefined) {
	if (!prefix) return false;
	return prefix.split('.').some(segment => segment.length > 0);
}

function splitContributionArgs<T, O extends PluginContributionOptions = PluginContributionOptions>(
	args: readonly (T | O)[],
	isOptions: (value: unknown) => value is O = isPlainContributionOptions as (value: unknown) => value is O,
): [T[], O | undefined] {
	const last = args.at(-1);
	if (isOptions(last)) return [args.slice(0, -1) as T[], last];
	return [args as T[], undefined];
}

function isPlainContributionOptions(value: unknown): value is PluginContributionOptions {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return false;
	return Object.keys(value).every(key => key === 'override');
}

function isCommandContributionOptions(value: unknown): value is PluginCommandContributionOptions {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return false;
	return Object.entries(value).every(([key, option]) => {
		if (key === 'override') return typeof option === 'boolean';
		if (key === 'guilds') return Array.isArray(option) && option.every(guild => typeof guild === 'string');
		return false;
	});
}
