import type { Awaitable, MakeRequired } from '../common';

export * from './api';
export * from './utils/constants';
export * from './utils/types';
export { calculateUserDefaultAvatarIndex } from './utils/utils';

/** JSON body accepted by the REST transport, including top-level bulk arrays. */
export type ApiRequestBody = Record<string, any> | readonly unknown[];

export interface ApiHandlerOptions {
	baseUrl?: string;
	domain?: string;
	token: string;
	debug?: boolean;
	agent?: string;
	smartBucket?: boolean;
	/**
	 * Milliseconds between lazy sweeps of idle rate-limit buckets; `0` disables sweeping. Defaults to `60_000`.
	 *
	 * A sweep runs from `request()` at most once per interval (there is no background timer). It forgets buckets
	 * with no queued, in-flight or parked request whose reset and last use are both more than one interval old,
	 * plus the aliases that pointed at them; a later request on that route starts from a fresh bucket.
	 *
	 * Set it by constructing the handler, for example `client.setServices({ rest: new ApiHandler({ ... }) })` or
	 * `manager.setRest(new ApiHandler({ ... }))`. In `workerProxy` mode only the manager's handler keeps buckets.
	 */
	bucketSweepInterval?: number;
	/**
	 * Per-attempt REST deadline in milliseconds; `0` disables it. Defaults to `30_000`.
	 *
	 * The deadline starts after `onRequest` observers and covers sending the request, receiving headers and
	 * reading the body. Bucket, global-gate and 429/502/503 retry waits are not included, and every retry gets a
	 * fresh deadline. An expired attempt rejects with `SeyfertError('API_REQUEST_TIMEOUT')` and is never retried
	 * automatically, because Discord may already have applied it. {@link ApiRequestOptions.timeout} overrides it
	 * per call.
	 *
	 * Set it by constructing the handler or through `client.rest.options.timeout`. On a `workerProxy` worker
	 * handler it has no effect: the manager's handler owns the default and only a per-call `timeout` is forwarded.
	 * Without a per-call value (or with `0`), the worker still stops waiting after 60 seconds with `WORKER_TIMEOUT`.
	 */
	timeout?: number;
	workerProxy?: boolean;
	type?: 'Bearer' | 'Bot';
}

export interface ApiHandlerInternalOptions extends MakeRequired<ApiHandlerOptions, 'baseUrl' | 'domain' | 'type'> {
	userAgent: string;
}

export interface RawFile {
	contentType?: string;
	data: ArrayBuffer | Buffer | Uint8Array | Uint8ClampedArray | boolean | number | string;
	key?: string;
	filename: string;
}

export interface ApiRequestOptions {
	body?: ApiRequestBody;
	query?: Record<string, any>;
	files?: RawFile[];
	auth?: boolean;
	reason?: string;
	route?: `/${string}`;
	unshift?: boolean;
	appendToFormData?: boolean;
	token?: string;
	/**
	 * Per-attempt deadline in milliseconds for this call; `0` disables the handler's {@link ApiHandlerOptions.timeout}.
	 *
	 * In `workerProxy` mode it is forwarded to the manager, and the worker waits that long plus its usual 60 second
	 * window for the answer before rejecting with `WORKER_TIMEOUT`.
	 */
	timeout?: number;
	/**
	 * Cancels this call. The returned promise rejects with `signal.reason` as soon as the signal aborts.
	 *
	 * A queued request is dropped without being sent. An in-flight request is aborted, so Discord may or may not
	 * have applied it. During a 429 or 502/503 retry wait the caller is rejected immediately, but the rate-limit
	 * slot stays held until the wait ends and the retry is not sent. In `workerProxy` mode the signal stays in the
	 * worker: the caller is rejected locally while the manager still executes the request.
	 */
	signal?: AbortSignal;
}

export type HttpMethods = 'GET' | 'DELETE' | 'PUT' | 'POST' | 'PATCH';

export interface RestObserverRequestPayload<TClient = unknown> {
	readonly client: TClient;
	readonly method: HttpMethods;
	readonly url: `/${string}`;
	readonly request: Readonly<ApiRequestOptions>;
}

export interface RestObserverSuccessPayload<TClient = unknown> extends RestObserverRequestPayload<TClient> {
	readonly response: Response;
}

export interface RestObserverFailPayload<TClient = unknown> extends RestObserverRequestPayload<TClient> {
	readonly error: unknown;
	readonly statusCode?: number;
}

export interface RestObserverRatelimitPayload<TClient = unknown> extends RestObserverRequestPayload<TClient> {
	readonly response: Response;
}

export interface RestObserver<TClient = unknown> {
	onRequest?(payload: RestObserverRequestPayload<TClient>): Awaitable<unknown>;
	onSuccess?(payload: RestObserverSuccessPayload<TClient>): Awaitable<unknown>;
	onFail?(payload: RestObserverFailPayload<TClient>): Awaitable<unknown>;
	onRatelimit?(payload: RestObserverRatelimitPayload<TClient>): Awaitable<unknown>;
}

export interface RestObserverEntry<TClient = unknown> {
	readonly plugin?: string;
	readonly observer: RestObserver<TClient>;
}

export interface RestObserveOptions {}

export type RestObserverDisposer = () => void;
