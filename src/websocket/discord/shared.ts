import type { InternalRuntimeConfig, InternalRuntimeConfigHTTP } from '../../client/base';
import type { Awaitable, DeepPartial, Logger } from '../../common';
import type {
	APIGatewayBotInfo,
	GatewayDispatchPayload,
	GatewayIntentBits,
	GatewayPresenceUpdateData,
	GatewaySendPayload,
} from '../../types';
import type { IdentifyProperties } from '../constants';
import type { WorkerMessages } from './worker';

export interface ShardDisconnectData {
	shardId: number;
	code: number;
	reason: string;
}

export interface ShardReconnectData {
	shardId: number;
}

export interface ShardManagerOptions extends ShardDetails {
	/** Important data which is used by the manager to connect shards to the gateway. */
	info: APIGatewayBotInfo;
	/**
	 * Delay in milliseconds to wait before spawning next shard. OPTIMAL IS ABOVE 5100. YOU DON'T WANT TO HIT THE RATE LIMIT!!!
	 * @default 5300
	 */
	spawnShardDelay?: number;
	/**
	 * Total amount of shards your bot uses. Useful for zero-downtime updates or resharding.
	 * @default 1
	 */
	totalShards?: number;
	shardStart?: number;
	shardEnd?: number;
	/**
	 * The payload handlers for messages on the shard.
	 */
	handlePayload(shardId: number, packet: GatewayDispatchPayload): unknown;
	handleSendPayload?(
		shardId: number,
		payload: GatewaySendPayload,
	): Awaitable<GatewaySendPayload | null | undefined | void>;
	onShardDisconnect?(data: ShardDisconnectData): Awaitable<unknown>;
	onShardReconnect?(data: ShardReconnectData): Awaitable<unknown>;
	/**
	 * wheter to send debug information to the console
	 */
	debug?: boolean;
	/**
	 * Set a presence.
	 */
	presence?: (shardId: number) => GatewayPresenceUpdateData;

	compress?: boolean;
	resharding?: {
		/**
		 * @returns the gateway connection info
		 */
		getInfo(): Promise<APIGatewayBotInfo>;
		interval: number;
		percentage: number;
	};
	reconnectTimeout?: number;
	connectionTimeout?: number;
}

export interface CustomManagerAdapter {
	/**
	 * Delivers a message to one worker instance. `generation` is `0` for a worker spawned normally and
	 * `workerData.generation` for a hot reload replacement. While a worker is hot reloaded, two instances share its
	 * id, so an adapter used with hot reload must route by both values.
	 *
	 * Reject only when the instance is gone; a lost ALLOW_CONNECT leaves that shard waiting for its Identify slot.
	 */
	postMessage(workerId: number, body: unknown, generation?: number): Awaitable<unknown>;
	spawn(workerData: WorkerData, env: Record<string, any>): Awaitable<unknown>;
	/**
	 * Stops one worker instance. Required for `WorkerManager.hotReload` in custom mode, which uses it to remove a
	 * failed replacement or a drained worker. An adapter used with hot reload must pass every message to
	 * `manager.handleWorkerMessage(message, generation)` with the generation of the instance that sent it, `0`
	 * included: an omitted generation means the worker’s active instance, which is the replacement once it is
	 * activated, so replies meant for a draining worker would reach its replacement. Report a crashed instance with
	 * `manager.handleWorkerExit(workerId, generation, error)`.
	 */
	terminate?(workerId: number, generation: number): Awaitable<unknown>;
}

interface WorkerManagerOptionsBase extends Omit<ShardManagerOptions, 'handlePayload' | 'presence' | 'properties'> {
	workers?: number;

	/**
	 * Environment variables to add to each worker.
	 * Variables managed by Seyfert take precedence over matching keys.
	 */
	workerEnv?: Readonly<Record<string, string>>;

	/**
	 * @default 8
	 */
	shardsPerWorker?: number;

	workerProxy?: boolean;

	/** @default 15000 */
	heartbeaterInterval?: number;

	handlePayload?(shardId: number, workerId: number, packet: GatewayDispatchPayload): any;

	presence?: (shardId: number, workerId: number) => GatewayPresenceUpdateData;

	handleWorkerMessage?(message: WorkerMessages): any;

	properties?: DeepPartial<NonNullable<ShardManagerOptions['properties']>>;

	getRC?(): Awaitable<InternalRuntimeConfig | InternalRuntimeConfigHTTP>;
}

export type WorkerManagerOptions =
	| (WorkerManagerOptionsBase & {
			mode?: 'threads';
			path: string;
			adapter?: CustomManagerAdapter;
	  })
	| (WorkerManagerOptionsBase & {
			mode: 'clusters';
			path: string;
			adapter?: CustomManagerAdapter;
	  })
	| (WorkerManagerOptionsBase & {
			mode: 'custom';
			adapter: CustomManagerAdapter;
			path?: string;
	  });

export interface ShardData {
	/** resume seq to resume connections */
	resume_seq: number | null;

	/**
	 * resume_gateway_url is the url to resume the connection
	 * @link https://docs.discord.com/developers/topics/gateway#ready-event
	 */
	resume_gateway_url?: string;

	/**
	 * session_id is the unique session id of the gateway
	 * do not mistake with the seyfert client which is named Client
	 */
	session_id?: string;
}

export interface ShardDetails {
	/** Bot token which is used to connect to Discord */
	token: string;
	/**
	 * The URL of the gateway which should be connected to.
	 * @default "wss://gateway.discord.gg"
	 */
	url?: string;
	/**
	 * The gateway version which should be used.
	 * @default 10
	 */
	version?: number;
	/**
	 * The calculated intent value of the events which the shard should receive.
	 */
	intents: GatewayIntentBits | number;
	/**
	 * Identify properties to use
	 */
	properties?: IdentifyProperties;
}

export interface ShardOptions extends ShardDetails {
	info: APIGatewayBotInfo;
	handlePayload(shardId: number, packet: GatewayDispatchPayload): unknown;
	onShardDisconnect?(data: ShardDisconnectData): Awaitable<unknown>;
	onShardReconnect?(data: ShardReconnectData): Awaitable<unknown>;
	ratelimitOptions?: {
		maxRequestsPerRateLimitTick: number;
		rateLimitResetInterval: number;
	};
	debugger?: Logger;
	compress: boolean;
	presence?: GatewayPresenceUpdateData;
	reconnectTimeout?: number;
	connectionTimeout?: number;
	/** @internal Grants a reconnect that will identify a slot in the owning manager's Identify queue. */
	queueIdentify?(connect: () => void): unknown;
}

export enum ShardSocketCloseCodes {
	Shutdown = 3000,
	ZombiedConnection = 3010,
	Reconnect = 3020,
	Resharding = 3030,
	ShutdownAll = 3040,
	Timeout = 3050,
}

export interface WorkerData {
	intents: number;
	token: string;
	path: string;
	shards: number[];
	totalShards: number;
	totalWorkers: number;
	mode: 'custom' | 'clusters' | 'threads';
	workerId: number;
	debug: boolean;
	workerProxy: boolean;
	info: APIGatewayBotInfo;
	compress: boolean;
	__USING_WATCHER__?: boolean;
	resharding: boolean;
	/** Set on a hot reload replacement, which only builds its cache until the manager switches to it. */
	hotReload?: boolean;
	/** The worker instance; `0` or unset for workers spawned normally. */
	generation?: number;
}
