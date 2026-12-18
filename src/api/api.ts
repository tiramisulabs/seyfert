import { randomUUID, type UUID } from 'node:crypto';
import {
	type Awaitable,
	BASE_HOST,
	createValidationMetadata,
	delay,
	Logger,
	lazyLoadPackage,
	SeyfertError,
	snowflakeToTimestamp,
} from '../common';
import { toArrayBuffer, toBuffer } from '../common/it/utils';
import type { WorkerData } from '../websocket';
import { WORKER_TIMEOUT_MS, type WorkerSendApiRequest } from '../websocket/discord/worker';
import { Bucket } from './bucket';
import { CDNRouter, Router } from './Router';
import type { APIRoutes } from './Routes';
import {
	type ApiHandlerInternalOptions,
	type ApiHandlerOptions,
	type ApiRequestBody,
	type ApiRequestOptions,
	DefaultUserAgent,
	type HttpMethods,
	type RawFile,
	type RequestHeaders,
	type RestObserveOptions,
	type RestObserver,
	type RestObserverDisposer,
	type RestObserverEntry,
} from './shared';
import { isBufferLike } from './utils/utils';

export type {
	RestObserveOptions,
	RestObserver,
	RestObserverDisposer,
	RestObserverEntry,
	RestObserverFailPayload,
	RestObserverRatelimitPayload,
	RestObserverRequestPayload,
	RestObserverSuccessPayload,
} from './shared';

export interface ApiHandler<TClient = unknown> {
	/* @internal */
	_proxy_?: APIRoutes;
	debugger?: Logger;
	/* @internal */
	workerData?: WorkerData;
}

export type OnRatelimitCallback = (response: Response, request: ApiRequestOptions) => Awaitable<any>;
export type OnSuccessRequestCallback = (method: HttpMethods, url: `/${string}`, response: Response) => Awaitable<any>;
export type OnFailRequestCallback = (
	method: HttpMethods,
	url: `/${string}`,
	error: unknown,
	statusCode?: number,
) => Awaitable<any>;
type InternalApiRequestOptions = ApiRequestOptions & { _50xRetries?: number };

// JavaScript timers use a signed 32-bit millisecond delay.
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MAX_BUCKET_RESET_DELAY_MS = MAX_TIMER_DELAY_MS - 1;
const MAX_SMART_BUCKET_RESET_AFTER_MS = Math.floor(MAX_TIMER_DELAY_MS / 1.5);
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BUCKET_SWEEP_INTERVAL_MS = 60_000;
const INTERACTION_CALLBACK_ROUTE = '/interactions/:id/:token/callback';

function parseRateLimitCount(raw: string | null, minimum: number): null | number | undefined {
	if (raw === null) return;
	if (!/^\d+$/.test(raw)) return null;
	const value = Number(raw);
	return Number.isSafeInteger(value) && value >= minimum ? value : null;
}

function parseRateLimitDelay(value: number | string | null): number | undefined {
	if (value === null || (typeof value === 'string' && value.trim() === '')) return;
	const milliseconds = Number(value) * 1000;
	return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : undefined;
}

export class ApiHandler<TClient = unknown> {
	options: ApiHandlerInternalOptions;
	globalBlock = false;
	ratelimits = new Map<string, Bucket>();
	readyQueue: (() => void)[] = [];
	private bucketAliases = new Map<string, string>();
	private nextBucketSweepAt = 0;
	private globalBlocks = new Map<string, (() => void)[]>();
	private globalTimers = new Map<string, ReturnType<typeof setTimeout>>();
	cdn = CDNRouter.createProxy();
	workerPromises?: Map<string, { resolve: (value: any) => any; reject: (error: any) => any }>;
	onRatelimit?: OnRatelimitCallback;
	onSuccessRequest?: OnSuccessRequestCallback;
	onFailRequest?: OnFailRequestCallback;
	pluginRestObserverProvider?: () => readonly RestObserverEntry[];
	pluginRestObserverClient?: TClient;
	private restObservers = new Map<symbol, RestObserverEntry<TClient>>();

	constructor(options: ApiHandlerOptions) {
		this.options = {
			baseUrl: 'api/v10',
			domain: BASE_HOST,
			type: 'Bot',
			...options,
			userAgent: DefaultUserAgent,
		};
		if (options.timeout !== undefined) validateTimerDelay('timeout', options.timeout);
		if (options.bucketSweepInterval !== undefined)
			validateTimerDelay('bucketSweepInterval', options.bucketSweepInterval);
		if (options.debug) this.debug = true;

		const worker_threads = lazyLoadPackage<typeof import('node:worker_threads')>('node:worker_threads');

		if (options.workerProxy && !worker_threads?.parentPort && !process.send)
			throw new SeyfertError('API_WORKER_PROXY_PARENT_REQUIRED', {
				metadata: { detail: 'Cannot use workerProxy without a parent.' },
			});
		if (options.workerProxy) this.workerPromises = new Map();

		if (worker_threads?.parentPort) {
			this.sendMessage = body => {
				// Structured clone would copy a view's whole backing buffer, and transferring the caller's buffers
				// would detach them. A private copy of exactly the file's bytes can be transferred instead.
				const transfer: ArrayBuffer[] = [];
				const files = body.requestOptions.files?.map(file => {
					if (!isBufferLike(file.data) || file.data instanceof ArrayBuffer) return file;
					const data = toArrayBuffer(file.data);
					transfer.push(data);
					return { ...file, data };
				});
				worker_threads.parentPort!.postMessage(
					{ ...body, requestOptions: { ...body.requestOptions, files } },
					transfer,
				);
			};
		} else if (process.send) {
			this.sendMessage = body => {
				const data = {
					...body,
					requestOptions: {
						...body.requestOptions,
						// JSON IPC only revives Buffers; other binary data would arrive as plain objects.
						files: body.requestOptions.files?.map(file =>
							isBufferLike(file.data) && !Buffer.isBuffer(file.data)
								? {
										...file,
										data:
											file.data instanceof ArrayBuffer
												? toBuffer(file.data)
												: Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength),
									}
								: file,
						),
					},
				};
				process.send!(data);
			};
		}
	}

	observe(observer: RestObserver<TClient>, _opts?: RestObserveOptions): RestObserverDisposer {
		const id = Symbol('rest-observer');
		this.restObservers.set(id, { observer });
		let disposed = false;

		return () => {
			if (disposed) return;
			disposed = true;
			this.restObservers.delete(id);
		};
	}

	set debug(active: boolean) {
		this.debugger = active
			? new Logger({
					name: '[API]',
				})
			: undefined;
	}

	get proxy() {
		return (this._proxy_ ??= new Router(this).createProxy());
	}

	globalUnblock() {
		for (const timer of this.globalTimers.values()) clearTimeout(timer);
		this.globalTimers.clear();
		for (const queue of this.globalBlocks.values()) {
			for (const callback of queue) callback();
		}
		this.globalBlocks.clear();
		this.globalBlock = false;
		let cb: (() => void) | undefined;
		while ((cb = this.readyQueue.shift())) {
			cb();
		}
	}

	randomUUID(): UUID {
		const uuid = randomUUID();
		if (this.workerPromises!.has(uuid)) return this.randomUUID();
		return uuid;
	}

	protected sendMessage(_body: WorkerSendApiRequest) {
		throw new SeyfertError('FUNCTION_NOT_IMPLEMENTED', {
			metadata: { detail: 'Function not implemented' },
		});
	}

	protected postMessage<T = unknown>(body: WorkerSendApiRequest, signal?: AbortSignal) {
		this.sendMessage(body);
		return new Promise<T>((res, rej) => {
			// The manager keeps executing an aborted request; the caller is only released locally.
			const onAbort = () => {
				clearTimeout(timeout);
				this.workerPromises!.delete(body.nonce);
				rej(signal!.reason);
			};
			const timeout = setTimeout(() => {
				signal?.removeEventListener('abort', onAbort);
				this.workerPromises!.delete(body.nonce);
				rej(
					new SeyfertError('WORKER_TIMEOUT', {
						metadata: {
							nonce: body.nonce,
							operation: 'API worker request',
							detail: `API worker request timed out (nonce: ${body.nonce}).`,
						},
					}),
				);
			}, workerRequestWait(body.requestOptions.timeout));
			this.workerPromises!.set(body.nonce, {
				resolve: value => {
					clearTimeout(timeout);
					signal?.removeEventListener('abort', onAbort);
					res(value);
				},
				reject: reason => {
					clearTimeout(timeout);
					signal?.removeEventListener('abort', onAbort);
					rej(reason);
				},
			});
			signal?.addEventListener('abort', onAbort, { once: true });
		});
	}

	private async notifyRequest(method: HttpMethods, url: `/${string}`, request: ApiRequestOptions) {
		await this.notifyRestObservers('onRequest', () =>
			freezeRestPayload({
				client: this.pluginRestObserverClient,
				method,
				url,
				request: readonlyRequestOptions(request),
			}),
		);
	}

	private async notifySuccessRequest(
		method: HttpMethods,
		url: `/${string}`,
		response: Response,
		request: ApiRequestOptions,
	) {
		await this.notifyRestObservers('onSuccess', () =>
			freezeRestPayload({
				client: this.pluginRestObserverClient,
				method,
				url,
				request: readonlyRequestOptions(request),
				response,
			}),
		);
		try {
			await this.onSuccessRequest?.(method, url, response);
		} catch (error) {
			this.debugger?.warn('onSuccessRequest callback error', error);
		}
	}

	private async notifyFailRequest(
		method: HttpMethods,
		url: `/${string}`,
		error: unknown,
		statusCode: number | undefined,
		request: ApiRequestOptions,
	) {
		await this.notifyRestObservers('onFail', () =>
			freezeRestPayload({
				client: this.pluginRestObserverClient,
				method,
				url,
				request: readonlyRequestOptions(request),
				error,
				statusCode,
			}),
		);
		try {
			await this.onFailRequest?.(method, url, error, statusCode);
		} catch (callbackError) {
			this.debugger?.warn('onFailRequest callback error', callbackError);
		}
	}

	private async notifyRatelimit(
		response: Response,
		request: ApiRequestOptions,
		method: HttpMethods,
		url: `/${string}`,
	) {
		await this.notifyRestObservers('onRatelimit', () =>
			freezeRestPayload({
				client: this.pluginRestObserverClient,
				method,
				url,
				request: readonlyRequestOptions(request),
				response,
			}),
		);
		try {
			await this.onRatelimit?.(response, request);
		} catch (error) {
			this.debugger?.warn('onRatelimit callback error', error);
		}
	}

	private async notifyRestObservers(name: keyof RestObserver, createPayload: () => unknown) {
		let payload: unknown;
		let hasPayload = false;
		const getPayload = () => {
			if (!hasPayload) {
				payload = createPayload();
				hasPayload = true;
			}
			return payload;
		};

		await this.notifyRestObserverEntries(name, getPayload, this.pluginRestObserverProvider?.() ?? []);
		await this.notifyRestObserverEntries(name, getPayload, this.restObservers.values());
	}

	private async notifyRestObserverEntries(
		name: keyof RestObserver,
		getPayload: () => unknown,
		entries: Iterable<RestObserverEntry>,
	) {
		for (const entry of entries) {
			const observer = entry.observer[name];
			if (!observer) continue;
			const payload = getPayload();
			try {
				await (observer as (payload: unknown) => Awaitable<unknown>)(payload);
			} catch (error) {
				const source = entry.plugin ? `[plugin:${entry.plugin}] ` : '';
				this.debugger?.warn(`${source}REST observer "${name}" callback error`, error);
			}
		}
	}

	async request<T = unknown>(method: HttpMethods, url: `/${string}`, request: ApiRequestOptions = {}): Promise<T> {
		const requestOptions = { ...request } as InternalApiRequestOptions;
		const { auth = true, signal } = requestOptions;
		let attempts = requestOptions._50xRetries ?? 0;
		delete requestOptions._50xRetries;
		const originTrace: { stack?: string } = {};
		Error.captureStackTrace(originTrace, this.request);
		if (requestOptions.timeout !== undefined) validateTimerDelay('timeout', requestOptions.timeout);
		if (signal?.aborted) return Promise.reject(signal.reason);

		if (this.options.workerProxy) {
			const nonce = this.randomUUID();
			// An AbortSignal cannot cross IPC (Bun throws DataCloneError); a numeric timeout is forwarded as is.
			delete requestOptions.signal;
			return this.postMessage<T>(
				{
					method,
					url,
					type: 'WORKER_API_REQUEST',
					workerId: this.workerData!.workerId,
					nonce,
					requestOptions: { auth, ...requestOptions },
				},
				signal,
			);
		}
		const route = requestOptions.route || this.routefy(url, method);
		// Each interaction accepts one initial response and callbacks are outside the global limit, so they are sent
		// without a bucket. An explicit `route` override keeps a bucket.
		const burst = !requestOptions.route && route === INTERACTION_CALLBACK_ROUTE;
		// routefy masks ids and tokens, but Discord scopes buckets by the top-level resource of the URL.
		const provisionalRoute = requestOptions.route || `${method}:${route}:${majorParameter(url)}`;
		if (!burst) this.sweepBuckets();
		let bucketRoute = this.bucketAliases.get(provisionalRoute) ?? provisionalRoute;
		const timeout =
			requestOptions.timeout ?? validateTimerDelay('timeout', this.options.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS);

		const callback = async (next: () => void, resolve: (data: any) => void, reject: (err: unknown) => void) => {
			// A sweep may have dropped the key this entry was queued under after learnBucket moved it; follow the alias.
			if (!burst) bucketRoute = this.bucketAliases.get(provisionalRoute) ?? bucketRoute;
			const headers = {
				'User-Agent': this.options.userAgent,
			} satisfies RequestHeaders;

			let data: string | FormData | undefined;
			let finalUrl: `/${string}`;

			try {
				({ data, finalUrl } = this.parseRequest({
					url,
					headers,
					request: { ...requestOptions, auth },
				}));
			} catch (err) {
				next();
				reject(err);
				return;
			}

			let response: Response;
			let attempt: RequestAttempt | undefined;

			try {
				const requestUrl = `${this.options.domain}/${this.options.baseUrl}${finalUrl}`;
				await this.notifyRequest(method, finalUrl, { ...request, auth });
				this.debugger?.debug(`Sending, Method: ${method} | Route: ${route} | Auth: ${auth}`);
				attempt = createRequestAttempt(
					timeout,
					signal,
					() =>
						new SeyfertError('API_REQUEST_TIMEOUT', {
							metadata: {
								method,
								// The masked route only: the final URL can carry a webhook or interaction token.
								route,
								timeout,
								detail: `REST request timed out after ${timeout}ms: ${method} ${route}`,
							},
						}),
				);
				response = await fetch(requestUrl, {
					method,
					headers,
					body: data,
					signal: attempt?.signal,
				});
				this.debugger?.debug(`Received response: ${response.statusText}(${response.status})`);
			} catch (err) {
				// Runtimes differ in what fetch rejects with after an abort; report the abort reason itself.
				const error = attempt?.signal.aborted ? attempt.signal.reason : err;
				attempt?.dispose();
				this.debugger?.debug('Fetch error', error);
				await this.notifyFailRequest(method, finalUrl, error, undefined, { ...request, auth });
				next();
				reject(error);
				return;
			}

			const now = Date.now();
			const headerNow = Date.parse(response.headers.get('date') ?? '');

			if (!burst) {
				bucketRoute = this.learnBucket(
					provisionalRoute,
					bucketRoute,
					url,
					response,
					requestOptions.route !== undefined,
				);
				this.setRatelimitsBucket(bucketRoute, response);
				this.setResetBucket(bucketRoute, response, now, headerNow, route);
				this.ratelimits.get(bucketRoute)!.process();
			}

			const observerResponse = response.clone();
			let result: unknown;
			try {
				result = await decodeResponse(response);
			} catch (err) {
				const error = attempt?.signal.aborted ? attempt.signal.reason : err;
				attempt?.dispose();
				await this.notifyFailRequest(method, finalUrl, error, response.status, { ...request, auth });
				next();
				reject(error);
				return;
			}
			attempt?.dispose();

			if (response.status >= 300) {
				const errorResult = normalizeErrorResult(result);
				if (response.status === 429) {
					const result429 = await this.handle429(
						bucketRoute,
						method,
						url,
						{ ...request, auth },
						observerResponse,
						typeof errorResult === 'string' ? errorResult : JSON.stringify(errorResult),
						next,
						reject,
						now,
						finalUrl,
					);
					if (result429 !== false) return resolve(result429);
					await this.notifyFailRequest(method, finalUrl, errorResult, response.status, { ...request, auth });
					return this.clearResetInterval(bucketRoute);
				}
				if ([502, 503].includes(response.status) && ++attempts < 4) {
					this.clearResetInterval(bucketRoute);
					return this.handle50X(method, url, requestOptions, attempts, next, resolve, reject);
				}
				this.clearResetInterval(bucketRoute);
				next();
				const parsedError = this.parseError(method, route, response, errorResult, originTrace);
				this.debugger?.warn(parsedError.message);
				await this.notifyFailRequest(method, finalUrl, parsedError, response.status, { ...request, auth });
				reject(parsedError);
				return;
			}

			await this.notifySuccessRequest(method, finalUrl, observerResponse, { ...request, auth });
			next();
			return resolve(result);
		};

		return new Promise((resolve, reject) => {
			const entry: Bucket['queue'][number] = { next: callback, resolve, reject };
			if (signal) {
				const onAbort = () => {
					// A queued entry is skipped by its bucket; an in-flight attempt is aborted by its own listener.
					entry.cancelled = true;
					reject(signal.reason);
				};
				const release = () => signal.removeEventListener('abort', onAbort);
				entry.resolve = value => {
					release();
					resolve(value);
				};
				entry.reject = error => {
					release();
					reject(error);
				};
				signal.addEventListener('abort', onAbort, { once: true });
			}
			const dispatch = () => {
				if (entry.cancelled) return;
				if (burst) return void callback(() => {}, entry.resolve, entry.reject);
				bucketRoute = this.bucketAliases.get(provisionalRoute) ?? bucketRoute;
				if (!this.ratelimits.has(bucketRoute)) {
					this.ratelimits.set(bucketRoute, new Bucket(1));
				}
				this.ratelimits.get(bucketRoute)!.push(entry, request.unshift);
			};
			const globalQueue = this.globalBlocks.get(this.globalRateLimitKey({ ...requestOptions, auth }));
			if (globalQueue && !url.startsWith('/interactions/')) {
				globalQueue.push(dispatch);
			} else {
				dispatch();
			}
		});
	}

	private learnBucket(
		provisionalRoute: string,
		currentRoute: string,
		url: `/${string}`,
		response: Response,
		hasRouteOverride: boolean,
	) {
		const hash = response.headers.get('x-ratelimit-bucket');
		if (!hash || hasRouteOverride) return currentRoute;

		const learnedRoute = `${hash}:${majorParameter(url)}`;
		this.bucketAliases.set(provisionalRoute, learnedRoute);

		// The provisional key may already be swept when a moved entry runs; start it on a fresh bucket then.
		const currentBucket = this.ratelimits.get(currentRoute) ?? new Bucket(1);
		const learnedBucket = this.ratelimits.get(learnedRoute);
		if (!learnedBucket) {
			this.ratelimits.set(learnedRoute, currentBucket);
			return learnedRoute;
		}
		if (learnedBucket !== currentBucket && currentBucket.queue.length) {
			learnedBucket.queue.push(...currentBucket.queue.splice(0));
		}
		return learnedRoute;
	}

	private globalRateLimitKey(request: ApiRequestOptions) {
		if (request.auth === false) return 'unauthenticated';
		return `${this.options.type}:${request.token || this.options.token}`;
	}

	private blockGlobal(request: ApiRequestOptions, retryAfter: number) {
		const key = this.globalRateLimitKey(request);
		if (!this.globalBlocks.has(key)) this.globalBlocks.set(key, []);
		const previousTimer = this.globalTimers.get(key);
		if (previousTimer) clearTimeout(previousTimer);
		this.globalBlock = true;
		this.globalTimers.set(
			key,
			setTimeout(() => this.unblockGlobal(key), retryAfter || 1),
		);
	}

	private unblockGlobal(key: string) {
		this.globalTimers.delete(key);
		const queue = this.globalBlocks.get(key) ?? [];
		this.globalBlocks.delete(key);
		this.globalBlock = this.globalBlocks.size > 0;
		for (const callback of queue) callback();
	}

	parseError(
		method: HttpMethods,
		route: `/${string}`,
		response: Response,
		result: string | Record<string, any>,
		originTrace?: { stack?: string },
	) {
		let errMessage = '';
		let code: string | undefined;
		const metadata: Record<string, unknown> = {
			method,
			route,
			status: response.status,
			statusText: response.statusText,
		};
		if (typeof result === 'object') {
			if (typeof result.code !== 'undefined') {
				code = String(result.code);
			}
			metadata.response = result;
			errMessage += `${result.message ?? 'Unknown'} ${result.code ?? ''}\n[${response.status} ${response.statusText}] ${method} ${route}`;

			if ('errors' in result) {
				const errors = this.parseValidationError(result.errors);
				errMessage += `\n${errors.join('\n') || JSON.stringify(result.errors, null, 2)}`;
			}
		} else {
			errMessage = `[${response.status} ${response.statusText}] ${method} ${route}`;
		}

		const error = new SeyfertError(`API_${response.statusText}_${code}`, {
			metadata: {
				...metadata,
				detail: errMessage,
			},
		});
		const originStack = originTrace?.stack;
		if (originStack) {
			const originLines = originStack
				.split('\n')
				.slice(1)
				.filter(
					line =>
						!line.includes('node:internal') &&
						!line.includes('/src/api/api.ts') &&
						!line.includes('\\src\\api\\api.ts'),
				);

			if (originLines.length) {
				error.stack = `${error.name}: ${error.message}\n${originLines.join('\n')}`;
			}
		}

		return error;
	}

	parseValidationError(data: Record<string, any>, path = '', errors: string[] = []) {
		for (const key in data) {
			if (key === '_errors') {
				for (const error of data[key]) {
					errors.push(`${path.slice(0, -1)} [${error.code}]: ${error.message}`);
				}
			} else if (typeof data[key] === 'object') {
				this.parseValidationError(data[key], `${path}${key}.`, errors);
			}
		}

		return errors;
	}

	async handle50X(
		method: HttpMethods,
		url: `/${string}`,
		request: ApiRequestOptions,
		attempts: number | (() => void),
		next: () => void = () => {},
		resolve?: (value: unknown) => void,
		reject?: (err: unknown) => void,
	) {
		const retryAttempt = typeof attempts === 'number' ? attempts : 0;
		const callback = typeof attempts === 'function' ? attempts : next;
		const requestOptions = {
			...request,
			unshift: true,
			...(retryAttempt > 0 ? { _50xRetries: retryAttempt } : {}),
		};

		const wait = Math.floor(Math.random() * 1900 + 100);
		this.debugger?.warn(`Handling a 50X status, retrying in ${wait}ms`);
		// Like handle429, hold the bucket through the backoff and queue the retry at its head before releasing it, so
		// requests queued behind it cannot overtake it. A retry parked behind an active global 429 gate is the
		// exception: requests already in the bucket may run before the gate releases it.
		await delay(wait);
		const retry = this.request(method, url, requestOptions as ApiRequestOptions);
		callback();
		return retry
			.then(value => {
				resolve?.(value);
				return value;
			})
			.catch(error => {
				// The bucket drops this promise, so a settled caller must not also see a rethrow.
				if (!reject) throw error;
				reject(error);
			});
	}

	async handle429(
		bucketKey: string,
		method: HttpMethods,
		url: `/${string}`,
		request: ApiRequestOptions,
		response: Response,
		result: string,
		next: () => void,
		reject: (err: unknown) => void,
		now: number,
		notifyUrl: `/${string}`,
	) {
		// Both learned and provisional bucket keys can contain the webhook token.
		const bucket = this.ratelimits.get(bucketKey);
		const route = this.routefy(url, method);
		let retryAfter: number | undefined;

		let data: Record<string, unknown> | undefined;
		try {
			const parsed: unknown = JSON.parse(result);
			if (isPlainObject(parsed)) data = parsed;
		} catch {}
		if (typeof data?.retry_after === 'number') {
			const value = parseRateLimitDelay(data.retry_after);
			if (value !== undefined && value <= MAX_TIMER_DELAY_MS) retryAfter = Math.ceil(value);
		}
		for (const header of ['retry-after', 'x-ratelimit-reset-after']) {
			if (retryAfter !== undefined) break;
			const value = parseRateLimitDelay(response.headers.get(header));
			if (value !== undefined && value <= MAX_TIMER_DELAY_MS) retryAfter = value;
		}

		if (retryAfter === undefined) {
			await this.notifyRatelimit(response, request, method, notifyUrl);
			this.debugger?.warn(`${route} Could not extract retry_after from 429 response. ${result}`);
			next();
			reject(
				new SeyfertError('INVALID_RETRY_AFTER', {
					metadata: {
						...{
							route,
							method,
							status: response.status,
							result,
						},
						detail: 'Could not extract retry_after from 429 response.',
					},
				}),
			);
			return false;
		}
		if (
			data?.global === true ||
			response.headers.has('x-ratelimit-global') ||
			response.headers.get('x-ratelimit-scope') === 'global'
		) {
			this.blockGlobal(request, retryAfter);
		}
		await this.notifyRatelimit(response, request, method, notifyUrl);

		if (this.debugger) {
			this.debugger.info(
				`${response.headers.get('x-ratelimit-global') ? 'Global' : 'Unexpected'} 429: ${result.slice(0, 256)}\n${now} ${method} ${route} ${response.status}: ${bucket?.remaining}/${bucket?.limit} left | Reset ${retryAfter} (${bucket ? bucket.reset - now : 0}ms left) | Scope ${response.headers.get('x-ratelimit-scope')}`,
			);
		}
		if (retryAfter) await delay(retryAfter);
		const retry = this.request(method, url, {
			...request,
			unshift: true,
		});
		next();
		return retry.catch(reject);
	}

	clearResetInterval(route: string) {
		const bucket = this.ratelimits.get(route);
		if (!bucket) return;
		clearTimeout(bucket.processingResetAfter as NodeJS.Timeout);
		bucket.processingResetAfter = undefined;
		bucket.resetAfter = 0;
	}

	/**
	 * Forgets buckets that are idle and past their reset, and aliases left without a target. It runs lazily from
	 * request() at most once per `bucketSweepInterval`; a queued, in-flight or parked bucket is never dropped.
	 */
	private sweepBuckets(now = Date.now()) {
		const interval = this.options.bucketSweepInterval ?? DEFAULT_BUCKET_SWEEP_INTERVAL_MS;
		if (!interval || now < this.nextBucketSweepAt) return;
		this.nextBucketSweepAt = now + interval;
		for (const [key, bucket] of this.ratelimits) {
			if (bucket.queue.length || bucket.processing || bucket.processingResetAfter) continue;
			if (Math.max(bucket.reset, bucket.last ?? 0) + interval > now) continue;
			this.ratelimits.delete(key);
		}
		for (const [alias, target] of this.bucketAliases) {
			if (!this.ratelimits.has(target)) this.bucketAliases.delete(alias);
		}
	}

	setResetBucket(route: string, resp: Response, now: number, headerNow: number, normalizedRoute = route) {
		const bucket = this.ratelimits.get(route)!;
		const retryAfterHeader = resp.headers.get('x-ratelimit-reset-after') ?? resp.headers.get('retry-after');
		const retryAfter = parseRateLimitDelay(retryAfterHeader);

		if (retryAfter !== undefined) {
			bucket.reset = Math.min(retryAfter || 1, MAX_BUCKET_RESET_DELAY_MS) + now;
		} else {
			const resetHeader = resp.headers.get('x-ratelimit-reset');
			const parsedReset = parseRateLimitDelay(resetHeader);
			if (parsedReset === undefined) {
				if (retryAfterHeader === null && resetHeader === null) bucket.reset = now;
				return;
			}

			let resetTime = parsedReset;
			if (normalizedRoute.endsWith('/reactions/:id') && resetTime - headerNow === 1000) {
				resetTime = now + 250;
			}
			bucket.reset = Math.min(Math.max(resetTime, now), now + MAX_BUCKET_RESET_DELAY_MS);
		}
	}

	setRatelimitsBucket(route: string, resp: Response) {
		const bucket = this.ratelimits.get(route)!;
		const limit = parseRateLimitCount(resp.headers.get('x-ratelimit-limit'), 1);
		const remaining = parseRateLimitCount(resp.headers.get('x-ratelimit-remaining'), 0);
		if (limit !== null && limit !== undefined) {
			bucket.limit = limit;
			bucket.remaining = Math.min(bucket.remaining, limit);
		}
		if (remaining === undefined) {
			bucket.remaining = Math.min(1, bucket.limit);
		} else if (remaining !== null) {
			bucket.remaining = Math.min(remaining, bucket.limit);
		}

		if (this.options.smartBucket) {
			if (typeof limit === 'number' && typeof remaining === 'number' && !bucket.resetAfter && limit === remaining + 1) {
				const resetAfter = parseRateLimitDelay(resp.headers.get('x-ratelimit-reset-after'));
				if (resetAfter !== undefined && resetAfter <= MAX_SMART_BUCKET_RESET_AFTER_MS) {
					bucket.resetAfter = resetAfter;
				}
			}

			if (bucket.resetAfter && !bucket.remaining) {
				bucket.triggerResetAfter();
			}
		}
	}

	parseRequest(options: { url: string; headers: RequestHeaders; request: ApiRequestOptions }) {
		let finalUrl = options.url;
		let data: string | FormData | undefined;
		if (options.request.auth) {
			const token = options.request.token || this.options.token;
			if (token === 'INVALID' || typeof token !== 'string' || token.length === 0) {
				throw new SeyfertError('INVALID_TOKEN', { metadata: { detail: 'token is not a string' } });
			}
			options.headers.Authorization = `${this.options.type} ${token}`;
		}
		if (options.request.query) {
			const params = new URLSearchParams();
			for (const [key, value] of Object.entries(options.request.query)) {
				if (value === null || value === undefined) continue;
				if (Array.isArray(value)) {
					for (const item of value) {
						if (item === null || item === undefined) continue;
						params.append(key, String(item));
					}
				} else {
					params.append(key, String(value));
				}
			}
			const query = params.toString();
			if (query) finalUrl += `${finalUrl.includes('?') ? '&' : '?'}${query}`;
		}

		if (options.request.files?.length || options.request.appendToFormData) {
			const formData = new FormData();

			for (const [index, file] of options.request.files?.entries() ?? []) {
				const fileKey = file.key ?? `files[${index}]`;
				const blobContent = isBufferLike(file.data)
					? file.data instanceof ArrayBuffer
						? file.data
						: toArrayBuffer(file.data)
					: `${file.data}`;
				const blob = new Blob([blobContent], { type: file.contentType });
				formData.append(fileKey, blob, file.filename);
			}

			if (options.request.body) {
				if (options.request.appendToFormData) {
					for (const [key, value] of Object.entries(options.request.body)) {
						formData.append(key, value);
					}
				} else {
					formData.append('payload_json', JSON.stringify(options.request.body));
				}
			}

			data = formData;
		} else if (options.request.body) {
			options.headers['Content-Type'] = 'application/json';
			data = JSON.stringify(options.request.body);
		}
		if (options.request.reason) {
			options.headers['X-Audit-Log-Reason'] = encodeURIComponent(options.request.reason);
		}
		return { data, finalUrl } as { data: typeof data; finalUrl: `/${string}` };
	}

	routefy(url: string, method: HttpMethods): `/${string}` {
		if (url.startsWith('/interactions/') && url.endsWith('/callback')) {
			return INTERACTION_CALLBACK_ROUTE;
		}

		let route = url
			.replace(/\/([a-z-]+)\/(?:[0-9]{17,19})/g, (match, p) =>
				p === 'channels' || p === 'guilds' || p === 'webhooks' ? match : `/${p}/:id`,
			)
			.replace(/\/reactions\/[^/]+/g, '/reactions/:id')
			.replace(/\/reactions\/:id\/[^/]+/g, '/reactions/:id/:userID')
			.replace(/^\/webhooks\/(\d+)\/[^/?]+/, '/webhooks/$1/:token');

		if (method === 'DELETE' && route.endsWith('/messages/:id')) {
			const messageID = url.slice(url.lastIndexOf('/') + 1);
			const createdAt = snowflakeToTimestamp(messageID);
			if (Date.now() - createdAt >= 1000 * 60 * 60 * 24 * 14) {
				method += '_OLD';
			} else if (Date.now() - createdAt <= 1000 * 10) {
				method += '_NEW';
			}
			route = method + route;
		}
		if (method === 'PUT' || method === 'DELETE') {
			const index = route.indexOf('/reactions');
			if (index !== -1) {
				route = `MODIFY${route.slice(0, index + 10)}`;
			}
		}
		return route as `/${string}`;
	}
}

export type RequestOptions = Pick<
	ApiRequestOptions,
	'reason' | 'auth' | 'appendToFormData' | 'token' | 'timeout' | 'signal'
>;

export type RestArguments<
	B extends ApiRequestBody | undefined,
	Q extends never | Record<string, any> = never,
	F extends RawFile[] = RawFile[],
> = (
	| {
			body: B;
			files?: F;
	  }
	| (Q extends never | undefined
			? {}
			: {
					query?: Q;
				})
) &
	RequestOptions;

export type RestArgumentsNoBody<Q extends never | Record<string, any> = never> = {
	query?: Q;
	files?: RawFile[];
} & RequestOptions;

export type RestArgumentsRequiredQuery<Q extends Record<string, any>> = Omit<RestArgumentsNoBody<Q>, 'query'> & {
	query: Q;
};

/**
 * How long a worker waits for the manager to answer a proxied request. A per-call deadline is added to the usual
 * liveness window, so a long attempt the manager is still allowed to run is not cut short on the worker.
 */
function workerRequestWait(timeout: number | undefined) {
	return Math.min(MAX_TIMER_DELAY_MS, WORKER_TIMEOUT_MS + (timeout || 0));
}

function validateTimerDelay(option: string, value: number) {
	if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIMER_DELAY_MS) return value;
	throw new SeyfertError('BAD_OPTION', {
		metadata: createValidationMetadata(`milliseconds between 0 and ${MAX_TIMER_DELAY_MS}`, value, {
			option,
			detail: `${option} must be a number of milliseconds between 0 and ${MAX_TIMER_DELAY_MS}.`,
		}),
	});
}

interface RequestAttempt {
	signal: AbortSignal;
	dispose(): void;
}

/**
 * Builds the signal for one fetch attempt from the per-attempt deadline and the caller's signal. It is composed by
 * hand because AbortSignal.any is missing on older supported runtimes and the deadline needs its own reason.
 */
function createRequestAttempt(
	timeout: number,
	signal: AbortSignal | undefined,
	createTimeoutError: () => unknown,
): RequestAttempt | undefined {
	if (!timeout && !signal) return;
	const controller = new AbortController();
	const timer = timeout ? setTimeout(() => controller.abort(createTimeoutError()), timeout) : undefined;
	const forwardAbort = () => controller.abort(signal!.reason);
	if (signal?.aborted) forwardAbort();
	else signal?.addEventListener('abort', forwardAbort, { once: true });
	return {
		signal: controller.signal,
		dispose() {
			clearTimeout(timer);
			signal?.removeEventListener('abort', forwardAbort);
		},
	};
}

function freezeRestPayload<T extends object>(payload: T): Readonly<T> {
	return Object.freeze(payload);
}

function readonlyRequestOptions(request: ApiRequestOptions): Readonly<ApiRequestOptions> {
	const clone: ApiRequestOptions = deepClonePlain({
		...request,
		body: request.body ? deepClonePlain(request.body) : undefined,
		query: request.query ? deepClonePlain(request.query) : undefined,
		files: request.files?.map(file => deepClonePlain(file)),
	});
	return deepFreezePlain(clone);
}

function deepClonePlain<T>(value: T): T {
	if (Array.isArray(value)) return value.map(deepClonePlain) as T;
	if (!isPlainObject(value)) return value;
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, deepClonePlain(entry)])) as T;
}

function deepFreezePlain<T>(value: T): Readonly<T> {
	if (Array.isArray(value)) {
		for (const entry of value) deepFreezePlain(entry);
		return Object.freeze(value) as Readonly<T>;
	}
	if (!isPlainObject(value)) return value as Readonly<T>;
	for (const entry of Object.values(value)) deepFreezePlain(entry);
	return Object.freeze(value) as Readonly<T>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function normalizeErrorResult(result: unknown): string | Record<string, any> {
	if (typeof result === 'string' || isPlainObject(result)) return result;
	return JSON.stringify(result) ?? String(result);
}

async function decodeResponse(response: Response) {
	const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
	if (response.status < 300 && contentType && !contentType.startsWith('text/') && !isJsonContentType(contentType)) {
		return response.arrayBuffer();
	}
	const text = await response.text();
	if (!text.length) return undefined;
	return isJsonContentType(contentType) ? JSON.parse(text) : text;
}

function isJsonContentType(contentType: string | undefined) {
	return contentType === 'application/json' || contentType?.endsWith('+json') === true;
}

function majorParameter(url: string) {
	const channel = url.match(/^\/channels\/([^/]+)/)?.[1];
	if (channel) return `channels:${channel}`;
	const guild = url.match(/^\/guilds\/([^/]+)/)?.[1];
	if (guild) return `guilds:${guild}`;
	const webhook = url.match(/^\/webhooks\/([^/]+)(?:\/([^/?]+))?/)?.slice(1);
	if (webhook?.[0]) return `webhooks:${webhook.filter(Boolean).join(':')}`;
	return '';
}
