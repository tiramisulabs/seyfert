import type { MockInstance } from 'vitest';
import { describe, expect, test, vi } from 'vitest';
import { ApiHandler } from '../src/api/api';
import { Bucket } from '../src/api/bucket';
import type { ApiRequestOptions, HttpMethods } from '../src/api/shared';

const route = '/channels/:id/messages' as const;
const method: HttpMethods = 'POST';
const url = '/channels/100000000000000001/messages' as const;

function createApi() {
	return new ApiHandler({ token: 'bot-token' });
}

function createRetryRequest(): ApiRequestOptions {
	return {
		body: { content: 'hello' },
		query: { around: '200000000000000002', limit: 50 },
		files: [
			{
				data: new Uint8Array([1, 2, 3]),
				filename: 'payload.bin',
				contentType: 'application/octet-stream',
			},
		],
		auth: false,
		reason: 'retry audit reason',
		route,
		unshift: false,
		appendToFormData: true,
		token: 'request-token',
		timeout: 5_000,
		signal: new AbortController().signal,
	};
}

function expectRequestOptionsPreserved(requestSpy: MockInstance<ApiHandler['request']>, request: ApiRequestOptions) {
	expect(requestSpy).toHaveBeenCalledWith(method, url, {
		...request,
		unshift: true,
	});
}

function createRetryScenario() {
	const retried = { ok: true };
	const api = createApi();
	const request = createRetryRequest();
	const requestSpy = vi.spyOn(api, 'request').mockResolvedValue(retried as never);
	const next = vi.fn();

	return { api, next, request, requestSpy, retried };
}

async function flushRetryContinuations() {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

describe('REST retry request options', () => {
	test('handle50X preserves every request option and forces unshift on retry', async () => {
		vi.useFakeTimers();
		try {
			const { api, next, request, requestSpy, retried } = createRetryScenario();
			const retry = api.handle50X(method, url, request, next);

			await vi.advanceTimersByTimeAsync(2_000);

			await expect(retry).resolves.toBe(retried);
			expectRequestOptionsPreserved(requestSpy, request);
		} finally {
			vi.useRealTimers();
		}
	});

	test('rejects the caller once when a 50X retry fails without leaving an unhandled rejection', async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response('upstream unavailable', { status: 503, statusText: 'Service Unavailable' }))
			.mockResolvedValueOnce(
				new Response('{"code":50013,"message":"Missing Permissions"}', {
					status: 403,
					statusText: 'Forbidden',
					headers: { 'content-type': 'application/json' },
				}),
			);
		vi.stubGlobal('fetch', fetchMock);
		try {
			const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example' });

			await expect(api.request('GET', '/channels/100000000000000001/messages')).rejects.toMatchObject({
				metadata: expect.objectContaining({ status: 403 }),
			});
			await new Promise(resolve => setTimeout(resolve, 10));

			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		}
	});

	test('a 503 retry keeps its place ahead of later requests on the same bucket', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const order: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>(async (_input, init) => {
				const content = JSON.parse(String(init?.body)).content as string;
				order.push(content);
				return order.length === 1
					? new Response('upstream unavailable', { status: 503, statusText: 'Service Unavailable' })
					: new Response('{}', { headers: { 'content-type': 'application/json' } });
			}),
		);
		try {
			const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example' });

			await Promise.all(['1', '2', '3'].map(content => api.request(method, url, { body: { content } })));
			expect(order).toEqual(['1', '1', '2', '3']);
		} finally {
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		}
	});

	test('aborting during a 50X backoff rejects the caller at once, holds the slot until the wait ends, and sends no retry', async () => {
		vi.useFakeTimers();
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const order: string[] = [];
		const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
			order.push(JSON.parse(String(init?.body)).content);
			return order.length === 1
				? new Response('upstream unavailable', { status: 503, statusText: 'Service Unavailable' })
				: new Response('{}', { headers: { 'content-type': 'application/json' } });
		});
		vi.stubGlobal('fetch', fetchMock);
		try {
			const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example' });
			const controller = new AbortController();
			const reason = new Error('caller gave up');

			const aborted = api.request(method, url, { body: { content: '1' }, signal: controller.signal });
			const queued = api.request(method, url, { body: { content: '2' } });
			await vi.advanceTimersByTimeAsync(0);
			controller.abort(reason);
			await expect(aborted).rejects.toBe(reason);

			await vi.advanceTimersByTimeAsync(99);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			await expect(queued).resolves.toEqual({});
			expect(order).toEqual(['1', '2']);
		} finally {
			vi.useRealTimers();
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		}
	});

	test('handle429 preserves every request option and forces unshift after a positive retry delay', async () => {
		vi.useFakeTimers();
		try {
			const { api, next, request, requestSpy, retried } = createRetryScenario();
			api.ratelimits.set(route, new Bucket(1));
			const response = new Response(JSON.stringify({ retry_after: 0.001 }), { status: 429 });
			const retry = api.handle429(
				route,
				method,
				url,
				request,
				response,
				JSON.stringify({ retry_after: 0.001 }),
				next,
				vi.fn(),
				Date.now(),
				url,
			);

			await flushRetryContinuations();
			expect(requestSpy).not.toHaveBeenCalled();
			expect(next).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);

			await expect(retry).resolves.toBe(retried);
			expect(next).toHaveBeenCalledTimes(1);
			expectRequestOptionsPreserved(requestSpy, request);
		} finally {
			vi.useRealTimers();
		}
	});
});
