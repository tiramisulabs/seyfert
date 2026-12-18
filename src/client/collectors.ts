import { randomUUID } from 'node:crypto';
import type { UsingClient } from '../commands';
import { type Awaitable, type CamelCase, ReplaceRegex } from '../common';
import type {
	CallbackEventHandler,
	ClientNameEvents,
	CustomEventsKeys,
	GatewayEvents,
	ResolveEventRunParams,
} from '../events';
import { resolveRawEventData } from '../events/utils';

export type AllClientEvents = CustomEventsKeys | ClientNameEvents;
type ClientDispatchEvent = AllClientEvents | GatewayEvents;
export type ParseClientEventName<T extends ClientDispatchEvent> = T extends GatewayEvents ? CamelCase<T> : T;

export type CollectorRunParameters<T extends AllClientEvents> = T extends CustomEventsKeys
	? ResolveEventRunParams<T>
	: Awaited<Parameters<CallbackEventHandler[ParseClientEventName<T>]>[0]>;

type RunData<T extends AllClientEvents> = {
	options: {
		event: T;
		idle?: number;
		timeout?: number;
		onStop?: (reason: string) => unknown;
		onStopError?: (reason: string, error: unknown) => unknown;
		filter: (arg: CollectorRunParameters<T>) => Awaitable<boolean>;
		run: (arg: CollectorRunParameters<T>, stop: (reason?: string) => void) => unknown;
		onRunError?: (arg: CollectorRunParameters<T>, error: unknown, stop: (reason?: string) => void) => unknown;
	};
	idle?: NodeJS.Timeout;
	timeout?: NodeJS.Timeout;
	nonce: string;
};

function normalizeCollectorEventName<T extends ClientDispatchEvent>(name: T): ParseClientEventName<T> {
	return (name === name.toUpperCase() ? ReplaceRegex.camel(name.toLowerCase()) : name) as ParseClientEventName<T>;
}

export class Collectors {
	readonly values = new Map<AllClientEvents, RunData<any>[]>();

	create<T extends AllClientEvents>(options: RunData<T>['options']) {
		const event = options.event;
		const nonce = randomUUID();

		if (!this.values.has(event)) {
			this.values.set(event, []);
		}

		this.values.get(event)!.push({
			options: {
				...options,
				event,
			} as RunData<any>['options'],
			idle:
				options.idle && options.idle > 0
					? setTimeout(() => {
							return this.delete(event, nonce, 'idle');
						}, options.idle)
					: undefined,
			timeout:
				options.timeout && options.timeout > 0
					? setTimeout(() => {
							return this.delete(event, nonce, 'timeout');
						}, options.timeout)
					: undefined,
			nonce,
		});
		return options;
	}

	private async delete(name: AllClientEvents, nonce: string, reason = 'unknown') {
		const collectors = this.values.get(name);

		if (!collectors?.length) {
			if (collectors) this.values.delete(name);
			return;
		}

		const index = collectors.findIndex(x => x.nonce === nonce);
		if (index === -1) return;
		const collector = collectors[index];
		clearTimeout(collector.idle);
		clearTimeout(collector.timeout);
		collectors.splice(index, 1);
		try {
			await collector.options.onStop?.(reason);
		} catch (e) {
			await collector.options.onStopError?.(reason, e);
		}
	}

	/**@internal */
	async run<T extends ClientDispatchEvent>(
		name: T,
		raw: T extends CustomEventsKeys
			? ResolveEventRunParams<T>
			: Awaited<Parameters<CallbackEventHandler[ParseClientEventName<T>]>[0]>,
		client: UsingClient,
		onError?: (error: unknown) => Awaitable<unknown>,
	) {
		const event = normalizeCollectorEventName(name);
		const collectors = this.values.get(event);
		if (!collectors) return;

		const data = (await resolveRawEventData(name, client, raw)) ?? raw;

		// One failing collector must not starve the others. Each failure goes to onError when given,
		// otherwise they are rethrown once every collector has run.
		const errors: unknown[] = [];
		for (const i of [...collectors]) {
			try {
				if (!(await i.options.filter(data as never))) continue;
				i.idle?.refresh();
				const stop = (reason = 'unknown') => {
					return this.delete(i.options.event, i.nonce, reason);
				};
				try {
					await i.options.run(data as never, stop);
				} catch (e) {
					await i.options.onRunError?.(data as never, e, stop);
				}
			} catch (error) {
				if (onError) await onError(error);
				else errors.push(error);
			}
		}
		if (errors.length === 1) throw errors[0];
		if (errors.length) throw new AggregateError(errors, `${errors.length} collectors failed for "${event}"`);
	}
}
