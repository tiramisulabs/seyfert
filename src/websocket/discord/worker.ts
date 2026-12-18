import type { ApiRequestOptions, CustomWorkerClientEvents, HttpMethods } from '../..';
import type { Identify, MakeRequired } from '../../common';
import type { GatewayDispatchPayload } from '../../types';
import type { ShardData } from './shared';
import type { SerializedWorkerError } from './workermanager';

export const WORKER_TIMEOUT_MS = 60_000;

export interface WorkerShardInfo {
	open: boolean;
	shardId: number;
	latency: number;
	resumable: boolean;
	workerId: number;
}

export type WorkerInfo = { shards: WorkerShardInfo[] };

type CreateWorkerMessage<T extends string, D extends object = object> = {
	type: T;
	workerId: number;
} & D;

export type WorkerRequestConnect = CreateWorkerMessage<'CONNECT_QUEUE', { shardId: number }>;
export type WorkerRequestConnectResharding = CreateWorkerMessage<'CONNECT_QUEUE_RESHARDING', { shardId: number }>;
export type WorkerReceivePayload = CreateWorkerMessage<
	'RECEIVE_PAYLOAD',
	{ shardId: number; payload: GatewayDispatchPayload }
>;
export type WorkerSendResultPayload = CreateWorkerMessage<'RESULT_PAYLOAD', { nonce: string }>;
export type WorkerSendCacheRequest = CreateWorkerMessage<
	'CACHE_REQUEST',
	{
		nonce: string;
		method:
			| 'capabilities'
			| 'increment'
			| 'scan'
			| 'bulkGet'
			| 'get'
			| 'bulkSet'
			| 'set'
			| 'bulkPatch'
			| 'patch'
			| 'values'
			| 'keys'
			| 'count'
			| 'bulkRemove'
			| 'remove'
			| 'flush'
			| 'contains'
			| 'getToRelationship'
			| 'removeRelationship'
			| 'removeToRelationship';
		args: unknown[];
	}
>;
export type WorkerSendShardInfo = CreateWorkerMessage<'SHARD_INFO', WorkerShardInfo & { nonce: string }>;
export type WorkerSendInfo = CreateWorkerMessage<'WORKER_INFO', WorkerInfo & { nonce: string }>;
export type WorkerReady = CreateWorkerMessage<'WORKER_READY'>;
export type WorkerReadyResharding = CreateWorkerMessage<'WORKER_READY_RESHARDING'>;
export type WorkerShardsConnected = CreateWorkerMessage<'WORKER_SHARDS_CONNECTED'>;
export type WorkerStart = CreateWorkerMessage<'WORKER_START'>;
export type WorkerStartResharding = CreateWorkerMessage<'WORKER_START_RESHARDING'>;
export type WorkerDisconnectedAllShardsResharding = CreateWorkerMessage<'DISCONNECTED_ALL_SHARDS_RESHARDING'>;
export type WorkerSendApiRequest = CreateWorkerMessage<
	'WORKER_API_REQUEST',
	{
		method: HttpMethods;
		url: `/${string}`;
		requestOptions: ApiRequestOptions;
		nonce: string;
	}
>;

export type WorkerSendEvalResponse = CreateWorkerMessage<
	'EVAL_RESPONSE',
	{
		response: unknown;
		/** Set when the callback threw or rejected, or its result could not be sent. */
		error?: SerializedWorkerError;
		nonce: string;
	}
>;

export type WorkerSendToWorkerEval = CreateWorkerMessage<
	'EVAL_TO_WORKER',
	{
		func: string;
		nonce: string;
		vars: string;
		toWorkerId: number;
	}
>;

/** Hot reload options that can cross the worker channel; see `WorkerManager.hotReload`. */
export interface WorkerHotReloadRequestOptions {
	/** Workers to reload, one after another. Defaults to every worker in id order. */
	workerIds?: readonly number[];
	/**
	 * How long a replacement may take until all its shards are ready. Defaults to 60s plus the time the connect
	 * queue needs for the worker's shards (5.5s per `max_concurrency` shards).
	 */
	readyTimeout?: number;
	/** How long a replaced worker may keep finishing in-flight work before its sessions close. @default 10000 */
	drainTimeout?: number;
	/** Keep reloading the remaining workers after one fails. @default false */
	continueOnError?: boolean;
}

export type WorkerRequestHotReload = CreateWorkerMessage<
	'HOT_RELOAD_REQUEST',
	{ nonce: string; options: WorkerHotReloadRequestOptions }
>;
export type WorkerHotReloadAck = CreateWorkerMessage<
	'HOT_RELOAD_ACK',
	{ nonce: string } & (
		| { session?: MakeRequired<ShardData>; error?: never }
		| { error: SerializedWorkerError; session?: never }
	)
>;

export type BaseWorkerMessage =
	| WorkerRequestConnect
	| WorkerReceivePayload
	| WorkerSendResultPayload
	| WorkerSendCacheRequest
	| WorkerSendShardInfo
	| WorkerSendInfo
	| WorkerReady
	| WorkerShardsConnected
	| WorkerSendApiRequest
	| WorkerSendEvalResponse
	| WorkerSendToWorkerEval
	| WorkerStart
	| WorkerStartResharding
	| WorkerRequestConnectResharding
	| WorkerReadyResharding
	| WorkerDisconnectedAllShardsResharding
	| WorkerRequestHotReload
	| WorkerHotReloadAck;

export type CustomWorkerClientMessages = {
	[K in keyof CustomWorkerClientEvents]: Identify<
		{
			type: K;
			workerId: number;
		} & Identify<CustomWorkerClientEvents[K] extends never ? {} : CustomWorkerClientEvents[K]>
	>;
};

export type ClientHeartbeaterMessages = ACKHeartbeat;

export type ACKHeartbeat = CreateWorkerMessage<'ACK_HEARTBEAT'>;

export type WorkerMessages =
	| ClientHeartbeaterMessages
	| {
			[K in BaseWorkerMessage['type']]: Identify<Extract<BaseWorkerMessage, { type: K }>>;
	  }[BaseWorkerMessage['type']]
	| CustomWorkerClientMessages[keyof CustomWorkerClientMessages];
