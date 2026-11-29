import type { AnyMiddlewareContext, MiddlewareStage } from './shared';

/** Dispatch order of the middleware stages. */
export const middlewareStages = [
	'beforePermissions',
	'beforeOptions',
	'afterOptions',
] as const satisfies readonly MiddlewareStage[];

// A registry symbol keeps the stage readable when a bot and its plugins load different Seyfert copies.
const stageKey = Symbol.for('seyfert.middleware.stage');

interface MiddlewareOwner {
	middlewares?: Partial<Record<string, AnyMiddlewareContext>>;
}

const registeredStages = new WeakMap<MiddlewareOwner, Map<string, MiddlewareStage>>();

function declaredStage(middleware: AnyMiddlewareContext | undefined): MiddlewareStage | undefined {
	return (middleware as { [stageKey]?: MiddlewareStage } | undefined)?.[stageKey];
}

/**
 * Returns a middleware that runs in `stage`.
 *
 * A different stage always produces a forwarding wrapper, so the caller's function keeps its own stage
 * wherever else it is registered.
 */
export function stageMiddleware<T extends AnyMiddlewareContext>(middleware: T, stage: MiddlewareStage | undefined): T {
	if (stage === undefined || (declaredStage(middleware) ?? 'afterOptions') === stage) return middleware;
	const staged = function (this: unknown, ...args: Parameters<T>) {
		return middleware.apply(this, args);
	} as T;
	Object.defineProperty(staged, stageKey, { value: stage });
	return staged;
}

/**
 * Remembers the stages of middlewares as they are registered, so code that later replaces a registered
 * handler with its own wrapper does not move the middleware back to `afterOptions`.
 */
export function registerMiddlewareStages(
	owner: MiddlewareOwner,
	middlewares: Partial<Record<string, AnyMiddlewareContext>>,
) {
	let stages = registeredStages.get(owner);
	if (!stages) registeredStages.set(owner, (stages = new Map()));
	for (const [name, middleware] of Object.entries(middlewares)) {
		stages.set(name, declaredStage(middleware) ?? 'afterOptions');
	}
}

export function getMiddlewareStage(owner: MiddlewareOwner, name: PropertyKey): MiddlewareStage {
	return (
		declaredStage(owner.middlewares?.[name as string]) ??
		registeredStages.get(owner)?.get(name as string) ??
		'afterOptions'
	);
}

export function hasMiddlewareInStage(owner: MiddlewareOwner, names: readonly PropertyKey[], stage: MiddlewareStage) {
	return names.some(name => !!owner.middlewares?.[name as string] && getMiddlewareStage(owner, name) === stage);
}
