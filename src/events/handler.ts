import type { Client, WorkerClient } from '../client';
import type { BaseClient } from '../client/base';
import { wrapRecordError } from '../client/plugins/errors';
import { orderedPluginContributions, type PluginOrderedContribution } from '../client/plugins/order';
import type { UsingClient } from '../commands';
import type { FileLoaded } from '../commands/handler';
import {
	type Awaitable,
	assertReloadSupported,
	BaseHandler,
	type CamelCase,
	type MakeRequired,
	magicImport,
	ReplaceRegex,
	type SnakeCase,
} from '../common';
import type { ClientEvents } from '../events/hooks';
import * as RawEvents from '../events/hooks';
import { normalizeEventName, resolveRawEventData } from '../events/utils';
import { type APIThreadChannel, ChannelType, type GatewayDispatchPayload } from '../types';
import type { ClientEvent, ClientNameEvents, CustomEvents, CustomEventsKeys, EventContext } from './event';

export type EventValue = MakeRequired<ClientEvent, '__filePath'> & {
	fired?: boolean;
};
export type GatewayEvents = Uppercase<SnakeCase<keyof ClientEvents>>;

export type ResolveEventParams<T extends ClientNameEvents | CustomEventsKeys | GatewayEvents> =
	T extends CustomEventsKeys
		? [...Parameters<CustomEvents[T]>, UsingClient]
		: T extends GatewayEvents
			? EventContext<{ data: { name: CamelCase<T> } }>
			: T extends ClientNameEvents
				? EventContext<{ data: { name: T } }>
				: never;

export type ResolveEventRunParams<T extends ClientNameEvents | CustomEventsKeys | GatewayEvents> =
	T extends CustomEventsKeys
		? Parameters<CustomEvents[T]>
		: T extends GatewayEvents
			? EventContext<{ data: { name: CamelCase<T> } }>
			: T extends ClientNameEvents
				? EventContext<{ data: { name: T } }>
				: never;

export type EventValues = {
	[K in CustomEventsKeys | GatewayEvents]: Omit<EventValue, 'run'> & {
		run(...args: ResolveEventRunParams<K>): Awaitable<unknown>;
	};
};

export interface CustomEventRunner {
	emit<T extends CustomEventsKeys>(name: T, ...args: ResolveEventRunParams<T>): Awaitable<void>;
	runCustom<T extends CustomEventsKeys>(name: T, ...args: ResolveEventRunParams<T>): Awaitable<void>;
}

type PluginEventListener = PluginOrderedContribution & {
	record: {
		plugin: { name: string; instanceId?: string };
		index: number;
	};
	name: string;
	handler: (...args: unknown[]) => unknown;
	active: boolean;
	once?: boolean;
	fired?: boolean;
};

type PluginAnyEventListener = PluginOrderedContribution & {
	record: {
		plugin: { name: string; instanceId?: string };
		index: number;
	};
	handler: (name: string, ...args: unknown[]) => unknown;
	active: boolean;
};

type OrderedPluginListener =
	| (PluginOrderedContribution & { listenerKind: 'event'; listener: PluginEventListener })
	| (PluginOrderedContribution & { listenerKind: 'any'; listener: PluginAnyEventListener });

type ClientWithPluginRegistry = BaseClient;

export class CustomEventHandler extends BaseHandler implements CustomEventRunner {
	constructor(protected client: ClientWithPluginRegistry) {
		super(client.logger);
	}

	onFail = (event: GatewayEvents | CustomEventsKeys | string, err: unknown) =>
		this.logger.warn('<Client>.events.onFail', err, event);

	values: Partial<EventValues> = {};

	emit<T extends CustomEventsKeys>(name: T, ...args: ResolveEventRunParams<T>) {
		return this.runCustom(name, ...args);
	}

	async runCustom<T extends CustomEventsKeys>(name: T, ...args: ResolveEventRunParams<T>) {
		const listeners = this.getPluginListeners(name);
		const anyListeners = this.getPluginAnyListeners();
		const Event = this.values[name];
		try {
			if ((!Event || (Event.data.once && Event.fired)) && !listeners.length && !anyListeners.length) {
				await this.runCollectors(name, args);
				return;
			}
			this.client.debugger?.debug(`executed a custom event [${name}]`, Event?.data.once ? 'once' : '');

			const tasks: Promise<unknown>[] = [];
			const collectors = this.runCollectors(name, args);
			if (collectors) tasks.push(Promise.resolve(collectors));
			if (Event && !(Event.data.once && Event.fired)) {
				if (Event.data.once) {
					Event.fired = true;
					tasks.push(
						Promise.resolve()
							.then(() => (Event.run as any)(...args, this.client))
							.catch(error => {
								Event.fired = false;
								throw error;
							}),
					);
				} else {
					tasks.push(Promise.resolve((Event.run as any)(...args, this.client)));
				}
			}
			const pluginTask = this.createPluginListenerTask(name, listeners, anyListeners, [...args, this.client]);
			if (pluginTask) tasks.push(pluginTask);
			await this.settleEventTasks(name, tasks);
		} catch (e) {
			await this.reportEventFailure(name, e);
		}
	}

	protected getPluginListeners(name: string) {
		const normalized = normalizeEventName(name);
		return orderedPluginContributions(
			(this.client.pluginRegistry?.events ?? []).filter(
				listener => listener.active && normalizeEventName(listener.name) === normalized,
			),
		);
	}

	protected getPluginAnyListeners() {
		return orderedPluginContributions(
			(this.client.pluginRegistry?.anyEvents ?? []).filter(listener => listener.active),
		);
	}

	protected getPluginErrorListeners() {
		return orderedPluginContributions(
			(this.client.pluginRegistry?.eventErrors ?? []).filter(listener => listener.active),
		);
	}

	// Each failing collector is reported like a failing listener, so it never skips the others or the rest of the dispatch.
	protected runCollectors(name: string, args: unknown) {
		return (
			this.client as BaseClient & {
				collectors?: {
					run(
						name: never,
						args: unknown,
						client: never,
						onError: (error: unknown) => Awaitable<unknown>,
					): Awaitable<unknown>;
				};
			}
		).collectors?.run(name as never, args, this.client as never, error => this.reportEventFailure(name, error));
	}

	// Plugin listeners are additive and ordered as one sequence across exact and onAny listeners.
	protected createPluginListenerTask(
		name: string,
		listeners: readonly PluginEventListener[],
		anyListeners: readonly PluginAnyEventListener[],
		args: readonly unknown[],
	) {
		const entries: OrderedPluginListener[] = [
			...listeners.map(listener => ({
				listener,
				listenerKind: 'event' as const,
				order: listener.order,
				sequence: listener.sequence,
			})),
			...anyListeners.map(listener => ({
				listener,
				listenerKind: 'any' as const,
				order: listener.order,
				sequence: listener.sequence,
			})),
		];
		const ordered = orderedPluginContributions(entries) as OrderedPluginListener[];
		if (!ordered.length) return;
		return Promise.resolve().then(async () => {
			for (const entry of ordered) {
				try {
					if (entry.listenerKind === 'event') {
						const listener = entry.listener;
						if (listener.once && listener.fired) continue;
						listener.fired = true;
						await listener.handler(...(args as unknown[]));
					} else {
						await entry.listener.handler(name, ...(args as unknown[]));
					}
				} catch (error) {
					await this.reportEventFailure(name, wrapRecordError(entry.listener.record, `event:${name}`, error));
				}
			}
		});
	}

	protected async settleEventTasks(
		name: GatewayEvents | CustomEventsKeys | string,
		tasks: readonly Promise<unknown>[],
	) {
		const results = await Promise.allSettled(tasks);
		await Promise.all(
			results.map(async result => {
				if (result.status === 'rejected') await this.reportEventFailure(name, result.reason);
			}),
		);
	}

	protected async reportEventFailure(name: GatewayEvents | CustomEventsKeys | string, error: unknown) {
		await Promise.all(
			this.getPluginErrorListeners().map(async listener => {
				try {
					await listener.handler(error, String(name));
				} catch (observerError) {
					this.logger.warn('<Client>.events.onError', observerError, name);
				}
			}),
		);
		await this.onFail(name, error);
	}
}

export class EventHandler extends CustomEventHandler {
	// Transforms can rename events, so reloads retain the raw export slot instead of relying on the resulting name.
	private sourceSlots = new WeakMap<object, number>();

	constructor(protected client: Client | WorkerClient) {
		super(client);
	}

	filter = (path: string) => path.endsWith('.js') || (!path.endsWith('.d.ts') && path.endsWith('.ts'));

	discordEvents = Object.keys(RawEvents).map(x => ReplaceRegex.camel(x.toLowerCase())) as ClientNameEvents[];

	set(events: ClientEvent[]) {
		for (const event of events) {
			const instance = this.callback(event);
			if (!instance) continue;
			if (typeof instance?.run !== 'function') {
				this.logger.warn(`Event "${instance.data?.name ?? 'unknown'}" is missing a 'run' function, ignoring it.`);
				continue;
			}
			this.values[normalizeEventName(instance.data.name) as CustomEventsKeys | GatewayEvents] = instance as EventValue;
		}
	}

	async load(eventsDir: string) {
		const paths = await this.loadFilesK<{ file: ClientEvent }>(await this.getFiles(eventsDir));

		for (const { events, file } of paths.map(x => ({
			events: this.onFile(x.file),
			file: x,
		}))) {
			if (!events) continue;
			for (const [sourceSlot, i] of events.entries()) {
				const instance = this.transformLoadedEvent(i, file.path, sourceSlot);
				if (!instance) continue;
				this.values[normalizeEventName(instance.data.name) as CustomEventsKeys | GatewayEvents] = instance;
			}
		}
	}

	private transformLoadedEvent(event: object, filePath: string, sourceSlot: number): EventValue | false {
		const transformed = this.client.runPluginHandlerTransformers('event', event);
		if (transformed === false) return false;
		const instance = this.callback(transformed as ClientEvent);
		if (!instance) return false;
		if (typeof instance.run !== 'function') {
			this.logger.warn(
				filePath.split(process.cwd()).slice(1).join(process.cwd()),
				'Missing run function, use `export default {...}` syntax',
			);
			return false;
		}
		instance.__filePath = filePath;
		const value = instance as EventValue;
		this.sourceSlots.set(value, sourceSlot);
		return value;
	}

	execute(raw: GatewayDispatchPayload, client: Client<true> | WorkerClient<true>, shardId: number): Promise<void> {
		if (!client.cache.trackMemberCount) return this.executePacket(raw, client, shardId);
		return client.cache.withGuildWriteOrder(raw, 'event', () => this.executePacket(raw, client, shardId));
	}

	private async executePacket(raw: GatewayDispatchPayload, client: Client<true> | WorkerClient<true>, shardId: number) {
		switch (raw.t) {
			case 'MESSAGE_DELETE':
				{
					if (!client.components.values.size) break;
					const value = client.components.values.get(raw.d.id);
					if (value) {
						client.components.deleteValue(value.messageId, 'messageDelete');
					}
				}
				break;
			case 'MESSAGE_DELETE_BULK':
				{
					if (!client.components.values.size) break;
					for (const id of raw.d.ids) {
						const value = client.components.values.get(id);
						if (value) {
							client.components.deleteValue(value.messageId, 'messageDelete');
						}
					}
				}
				break;
			case 'GUILD_DELETE':
				{
					if (!client.components.values.size) break;
					// ignore unavailable guilds?
					if (raw.d.unavailable) break;
					for (const [messageId, value] of client.components.values) {
						if (value.guildId === raw.d.id) client.components.deleteValue(messageId, 'guildDelete');
					}
				}
				break;
			case 'CHANNEL_DELETE':
				{
					if (!client.components.values.size) break;

					if (raw.d.type === ChannelType.DM || raw.d.type === ChannelType.GroupDM) {
						for (const value of client.components.values) {
							if (raw.d.id === value[1].channelId) client.components.deleteValue(value[0], 'channelDelete');
						}
					} else {
						if (!raw.d.guild_id) break;
						// this is why we dont recommend to use collectors, use ComponentCommand instead
						const channels = await client.cache.channels?.valuesRaw(raw.d.guild_id);
						const threads = channels
							?.filter(
								x =>
									[ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread].includes(
										x.type,
									) && (x as APIThreadChannel).parent_id === raw.d.id,
							)
							.map(x => x.id);
						for (const value of client.components.values) {
							const channelId = value[1].channelId;
							if (raw.d.id === channelId || threads?.includes(channelId)) {
								client.components.deleteValue(value[0], 'channelDelete');
							}
						}
					}
				}
				break;
			case 'THREAD_DELETE':
				{
					if (!client.components.values.size) break;
					for (const value of client.components.values) {
						if (value[1].channelId === raw.d.id) {
							client.components.deleteValue(value[0], 'channelDelete');
						}
					}
				}
				break;
		}

		// Collectors start first: their hook issues its old-value reads before runEvent issues this packet's cache write.
		const tasks = [
			client.cache.withoutGuildWriteOrder(() => this.runGatewayCollectors(raw.t, raw.d)),
			this.runEvent(raw.t as never, client, raw.d, shardId),
		];
		if (client.cache.trackMemberCount) {
			// A rejected task (e.g. a throwing onFail) must not release a dispatch while its cache phase still runs.
			const outcomes = await Promise.allSettled(tasks);
			for (const outcome of outcomes) {
				if (outcome.status === 'rejected') throw outcome.reason;
			}
		} else await Promise.all(tasks);
	}

	/**
	 * Runs the collectors of a gateway event, reporting each failing collector through the event error path.
	 * @internal
	 */
	runGatewayCollectors(name: GatewayEvents, data: unknown) {
		return this.runCollectors(name, data);
	}

	runEvent(
		name: GatewayEvents,
		client: Client | WorkerClient,
		packet: unknown,
		shardId: number,
		runCache = true,
	): Promise<void> {
		return runCache && client.cache.trackMemberCount
			? client.cache.withGuildWriteOrder({ t: name, d: packet } as GatewayDispatchPayload, 'hook', () =>
					this.runEventData(name, client, packet, shardId, runCache),
				)
			: this.runEventData(name, client, packet, shardId, runCache);
	}

	private async runEventData(
		name: GatewayEvents,
		client: Client | WorkerClient,
		packet: unknown,
		shardId: number,
		runCache: boolean,
	) {
		const listeners = this.getPluginListeners(name);
		const anyListeners = this.getPluginAnyListeners();
		const Event = this.values[name];
		try {
			if ((!Event || (Event.data.once && Event.fired)) && !listeners.length && !anyListeners.length) {
				return runCache
					? this.client.cache.onPacket({
							t: name,
							d: packet,
						} as GatewayDispatchPayload)
					: undefined;
			}
			// Hooks issue their old-value reads synchronously, before the cache write below. Awaiting the hook first would
			// delay this packet's write past later packets that have no listeners, letting the stale write land last.
			const hookResult = settleOutcome(() =>
				client.cache.withoutGuildWriteOrder(() => resolveRawEventData(name, client, packet)),
			);
			const cacheResult = runCache
				? settleOutcome(() =>
						this.client.cache.onPacket({
							t: name,
							d: packet,
						} as GatewayDispatchPayload),
					)
				: undefined;

			let hook = packet;
			let transformed = false;
			const [hookOutcome, cacheOutcome] = await Promise.all([hookResult, cacheResult]);
			try {
				if (hookOutcome.ok) {
					hook = hookOutcome.value;
					transformed = true;
				} else await this.reportEventFailure(name, hookOutcome.error);
			} finally {
				// A failing cache adapter must not silence listeners; they run against whatever the cache holds. Its failure
				// is reported even when reporting the hook's failure threw.
				if (cacheOutcome && !cacheOutcome.ok) await this.reportEventFailure(name, cacheOutcome.error);
			}

			const tasks: Promise<unknown>[] = [];
			if (transformed && Event && !(Event.data.once && Event.fired)) {
				if (Event.data.once) {
					Event.fired = true;
					tasks.push(
						Promise.resolve()
							.then(() => (Event.run as any)(hook, client, shardId))
							.catch(error => {
								Event.fired = false;
								throw error;
							}),
					);
				} else {
					tasks.push(Promise.resolve((Event.run as any)(hook, client, shardId)));
				}
			}
			if (transformed) {
				const pluginTask = this.createPluginListenerTask(name, listeners, anyListeners, [hook, client, shardId]);
				if (pluginTask) tasks.push(pluginTask);
			}
			await this.settleEventTasks(name, tasks);
		} catch (e) {
			await this.reportEventFailure(name, e);
		}
	}

	async reload(name: GatewayEvents | CustomEventsKeys) {
		assertReloadSupported();
		const event = this.values[name];
		if (!event?.__filePath) return null;
		const filePath = event.__filePath;
		const requestedSourceSlot = this.sourceSlots.get(event);
		const previous = Object.entries(this.values).filter(([, current]) => current.__filePath === filePath);
		delete require.cache[filePath];
		const imported = await magicImport(filePath);
		const loaded = this.onFile({ default: imported.default ?? imported });
		const materialized = (loaded ?? []).map((current, sourceSlot) => {
			const instance = this.transformLoadedEvent(current, filePath, sourceSlot);
			const sourceName =
				typeof current === 'object' && current !== null && 'data' in current
					? normalizeEventName((current as ClientEvent).data.name)
					: undefined;
			return { sourceSlot, sourceName, instance };
		});

		for (const [currentName] of previous) {
			delete this.values[currentName as keyof EventValues];
		}

		let reloaded: EventValue | null = null;
		for (const current of materialized) {
			if (!current.instance) continue;
			const currentName = normalizeEventName(current.instance.data.name) as CustomEventsKeys | GatewayEvents;
			this.values[currentName] = current.instance;
			if (current.sourceSlot === requestedSourceSlot || current.sourceName === name || currentName === name) {
				reloaded = current.instance;
			}
		}
		return reloaded;
	}

	async reloadAll(stopIfFail = true) {
		const files = new Set<string>();
		for (const [name, event] of Object.entries(this.values)) {
			if (!event.__filePath || files.has(event.__filePath)) continue;
			files.add(event.__filePath);
			try {
				await this.reload(name as GatewayEvents | CustomEventsKeys);
			} catch (e) {
				if (stopIfFail) {
					throw e;
				}
			}
		}
	}

	onFile(file: FileLoaded<ClientEvent>): ClientEvent[] | undefined {
		return file.default ? (Array.isArray(file.default) ? file.default : [file.default]) : undefined;
	}

	callback = (file: ClientEvent): ClientEvent | false => file;
}

type TaskOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

// Observes a rejection as soon as it happens, so a task failing while another one is awaited is never unhandled.
function settleOutcome<T>(task: () => Awaitable<T>): Promise<TaskOutcome<T>> {
	try {
		return Promise.resolve(task()).then(
			(value): TaskOutcome<T> => ({ ok: true, value }),
			(error): TaskOutcome<T> => ({ ok: false, error }),
		);
	} catch (error) {
		return Promise.resolve({ ok: false, error });
	}
}
