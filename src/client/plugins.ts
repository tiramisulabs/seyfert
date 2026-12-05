import type { Awaitable } from '../common/types/util';
import type { BaseClientOptions, ContextScope, ContextScopeContext } from './base';
import { wrapPluginError } from './plugins/errors';

export type { SeyfertPluginErrorCode } from './plugins/errors';
export { SeyfertPluginAggregateError, SeyfertPluginError } from './plugins/errors';
/** Runs a plugin lifecycle hook; external harnesses that drive client startup (such as a mock client) use it. */
export { runPluginHooks } from './plugins/runtime';
export { createSharedKey } from './plugins/shared';
export { PluginOrder } from './plugins/types';

import type {
	AnySeyfertPlugin,
	ExtendOf,
	PluginClientMap,
	PluginContextMap,
	PluginMiddlewareMap,
	PluginRequirementInput,
	SeyfertPlugin,
	SeyfertPluginApi,
	SeyfertPluginClient,
	SeyfertPluginOptions,
	SeyfertPluginTeardownApi,
} from './plugins/types';

export type {
	AnySeyfertPlugin,
	ContextOf,
	ExtendOf,
	HandleableComponent,
	HandleableModal,
	MiddlewaresOf,
	PluginAutocompleteNext,
	PluginAutocompletePayload,
	PluginAutocompleteWrapper,
	PluginCacheResourceConstructor,
	PluginCacheResourceOptions,
	PluginClientMap,
	PluginCommandContributionOptions,
	PluginCommandLoadable,
	PluginCommandObserver,
	PluginCommandObserverCommand,
	PluginCommandObserverContext,
	PluginContextInteraction,
	PluginContextMap,
	PluginContextMapOf,
	PluginContextOf,
	PluginContributionOptions,
	PluginDiagnosticCode,
	PluginDiagnosticMessage,
	PluginDiagnosticSeverity,
	PluginDiagnostics,
	PluginDisposer,
	PluginEventErrorHandler,
	PluginExtensionOf,
	PluginGatewayDispatchInterceptor,
	PluginGatewayDispatchMeta,
	PluginGatewayDispatchNext,
	PluginGatewaySendPayload,
	PluginGatewaySendPayloadWrapper,
	PluginHandlerConstructor,
	PluginHandlerCreator,
	PluginHandlerInstance,
	PluginHandlerKind,
	PluginHandlerMetadata,
	PluginHandlerOptions,
	PluginHandlerTransformer,
	PluginHookHandler,
	PluginHookName,
	PluginHookPayload,
	PluginHookPayloadFor,
	PluginIntentResolvable,
	PluginLangOptions,
	PluginLifecyclePhase,
	PluginLifecycleStatus,
	PluginLoadedMetadata,
	PluginMiddlewareDenialMetadata,
	PluginMiddlewareInvocation,
	PluginMiddlewareMap,
	PluginMiddlewareOptions,
	PluginMiddlewareRun,
	PluginMiddlewaresMapOf,
	PluginMiddlewaresOf,
	PluginMiddlewareWrapper,
	PluginOrderOpt,
	PluginRequirement,
	PluginRequirementDiagnostic,
	PluginRequirementInput,
	PluginRestFailPayload,
	PluginRestObserver,
	PluginRestRatelimitPayload,
	PluginRestRequestPayload,
	PluginRestSuccessPayload,
	PluginSharedOptions,
	PluginSharedRegistry,
	PluginUploadCommandsMetadata,
	PluginUsingClient,
	RegisteredPluginContext,
	RegisteredPluginExtension,
	RegisteredPluginMiddlewares,
	RegisteredPluginShared,
	RegisteredPlugins,
	ResolvedPluginList,
	SemverRange,
	SeyfertCommandDefaults,
	SeyfertComponentDefaults,
	SeyfertModalDefaults,
	SeyfertPlugin,
	SeyfertPluginApi,
	SeyfertPluginClient,
	SeyfertPluginHooks,
	SeyfertPluginOptions,
	SeyfertPluginTeardownApi,
	SeyfertRegistry,
	SharedKey,
	SharedValue,
} from './plugins/types';

// Materialize callback extensions without blocking inference from explicit annotations.
type InferredPluginExtension<E extends object> = { [K in keyof E]: E[K] };

type CreatePluginInputBase<
	Name extends string,
	I extends readonly AnySeyfertPlugin[],
	E extends object,
	C extends object,
	M extends PluginMiddlewareMap,
> = {
	readonly name: Name;
	readonly instanceId?: string;
	readonly imports?: I;
	readonly requires?: readonly PluginRequirementInput[];
	readonly client?: PluginClientMap<E, I>;
	readonly ctx?: PluginContextMap<C, I, E>;
	readonly middlewares?: M;
	readonly globalMiddlewares?: readonly (keyof M & string)[];
	options?(current: Readonly<BaseClientOptions>): SeyfertPluginOptions;
	register?(api: SeyfertPluginApi<M, ExtendOf<I> & InferredPluginExtension<E>>): void;
	setup?(
		client: SeyfertPluginClient & ExtendOf<I> & InferredPluginExtension<E>,
		api?: SeyfertPluginApi<M, ExtendOf<I> & InferredPluginExtension<E>>,
	): Awaitable<void>;
	teardown?(
		client: SeyfertPluginClient & ExtendOf<I> & InferredPluginExtension<E>,
		api?: SeyfertPluginTeardownApi,
	): Awaitable<void>;
};

type CreatePluginReservedKey =
	| keyof CreatePluginInputBase<string, readonly AnySeyfertPlugin[], object, object, PluginMiddlewareMap>
	| 'meta';
type CreatePluginExtra<T extends object> = Omit<T, CreatePluginReservedKey>;

// TS7 exact-optional checking retains undefined in optional parameter tuple elements.
type RequiredPluginLifecycleParameters<T extends readonly unknown[]> = {
	[K in keyof T]-?: Exclude<T[K], undefined>;
};

// Check parameter types after inference while preserving required API callbacks accepted by lifecycle methods.
type CreatePluginLifecycleCheck<
	I extends readonly AnySeyfertPlugin[],
	E extends object,
	M extends PluginMiddlewareMap,
> = {
	readonly [K in 'register' | 'setup' | 'teardown']?: (
		...args: RequiredPluginLifecycleParameters<Parameters<NonNullable<CreatePluginInputBase<string, I, E, {}, M>[K]>>>
	) => ReturnType<NonNullable<CreatePluginInputBase<string, I, E, {}, M>[K]>>;
};

type CreatePluginInputWithMeta<
	Name extends string,
	I extends readonly AnySeyfertPlugin[],
	E extends object,
	C extends object,
	M extends PluginMiddlewareMap,
	Meta,
> = CreatePluginInputBase<Name, I, E, C, M> & { readonly meta: Meta };

type CreatePluginInputWithoutMeta<
	Name extends string,
	I extends readonly AnySeyfertPlugin[],
	E extends object,
	C extends object,
	M extends PluginMiddlewareMap,
> = CreatePluginInputBase<Name, I, E, C, M> & { readonly meta?: never };

type CreatePluginOutputBase<
	Name extends string,
	I extends readonly AnySeyfertPlugin[],
	E extends object,
	C extends object,
	M extends PluginMiddlewareMap,
> = Omit<SeyfertPlugin<E, C, I, M>, 'meta'> & {
	readonly name: Name;
	readonly instanceId?: string;
	readonly imports?: I;
	readonly requires?: readonly PluginRequirementInput[];
	readonly client?: PluginClientMap<E, I>;
	readonly ctx?: PluginContextMap<C, I, E>;
	readonly middlewares?: M;
	readonly globalMiddlewares?: readonly (keyof M & string)[];
};

type CreatePluginOutputWithMeta<
	Name extends string,
	I extends readonly AnySeyfertPlugin[],
	E extends object,
	C extends object,
	M extends PluginMiddlewareMap,
	Meta,
> = CreatePluginOutputBase<Name, I, E, C, M> & { readonly meta: Meta };

export function createPlugin<
	const Name extends string,
	const I extends readonly AnySeyfertPlugin[] = readonly [],
	E extends object = {},
	C extends object = {},
	M extends PluginMiddlewareMap = {},
	const Meta = never,
	const Extra extends object = {},
>(
	plugin: CreatePluginInputWithMeta<Name, I, E, C, M, Meta> & Extra & CreatePluginLifecycleCheck<I, NoInfer<E>, M>,
): CreatePluginOutputWithMeta<Name, I, E, C, M, Meta> & CreatePluginExtra<Extra>;
export function createPlugin<
	const Name extends string,
	const I extends readonly AnySeyfertPlugin[] = readonly [],
	E extends object = {},
	C extends object = {},
	M extends PluginMiddlewareMap = {},
	const Extra extends object = {},
>(
	plugin: CreatePluginInputWithoutMeta<Name, I, E, C, M> & Extra & CreatePluginLifecycleCheck<I, NoInfer<E>, M>,
): CreatePluginOutputBase<Name, I, E, C, M> & CreatePluginExtra<Extra>;
export function createPlugin(
	plugin: CreatePluginInputBase<string, readonly AnySeyfertPlugin[], object, object, PluginMiddlewareMap> & object,
) {
	return plugin;
}

export function createPluginFactory<O extends object, P extends AnySeyfertPlugin>(setup: {
	defaults: O;
	validate?: (options: O) => void;
	factory: (options: O) => P;
}): (options?: Partial<O>) => P {
	return (options?: Partial<O>) => {
		const resolved = { ...setup.defaults, ...options } as O;
		try {
			setup.validate?.(resolved);
			return setup.factory(resolved);
		} catch (error) {
			throw wrapPluginError('<createPluginFactory>', 'options', -1, error);
		}
	};
}

export function definePlugins<const TPlugins extends readonly AnySeyfertPlugin[]>(plugins: TPlugins): TPlugins;
export function definePlugins<const TPlugins extends readonly AnySeyfertPlugin[]>(...plugins: TPlugins): TPlugins;
export function definePlugins<const TPlugins extends readonly AnySeyfertPlugin[]>(
	...plugins: TPlugins | [TPlugins]
): TPlugins {
	return (Array.isArray(plugins[0]) ? plugins[0] : plugins) as TPlugins;
}

export function createContextScope(scope: ContextScope): ContextScope {
	return scope;
}

export function runContextScopes<T>(
	scopes: readonly ContextScope[] | undefined,
	context: ContextScopeContext,
	run: () => Awaitable<T>,
): Awaitable<T> {
	if (!scopes?.length) return run();

	const scopedRun = scopes.reduceRight<() => Awaitable<T>>((next, scope) => () => scope(context, next), run);
	return scopedRun();
}
