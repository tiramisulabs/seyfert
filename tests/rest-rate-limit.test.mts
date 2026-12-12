import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiHandler } from '../src/api/api';
import { Bucket } from '../src/api/bucket';

function createApi() {
	return new ApiHandler({ token: 'bot-token', domain: 'https://discord.example' });
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('Discord REST rate limits', () => {
	test('waits for X-RateLimit-Reset when relative reset headers are absent', async () => {
		vi.useFakeTimers();
		const now = 1_700_000_000_000;
		vi.setSystemTime(now);
		const fetchMock = vi.fn<typeof fetch>(
			async () =>
				new Response('{}', {
					headers: {
						'content-type': 'application/json',
						'x-ratelimit-limit': '1',
						'x-ratelimit-remaining': '0',
						'x-ratelimit-reset': String((now + 1_000) / 1_000),
					},
				}),
		);
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const route = '/channels/100000000000000001/messages' as const;

		await api.request('GET', route);
		const queued = api.request('GET', route);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1_001);

		await expect(queued).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test('separates provisional buckets by HTTP method', async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response('{}', {
					headers: {
						'content-type': 'application/json',
						'x-ratelimit-limit': '1',
						'x-ratelimit-remaining': '0',
						'x-ratelimit-reset-after': '1',
					},
				}),
			)
			.mockResolvedValueOnce(new Response('{}', { headers: { 'content-type': 'application/json' } }));
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const route = '/channels/100000000000000001/messages' as const;

		await api.request('POST', route, { body: { content: 'hello' } });
		await expect(api.request('GET', route)).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test('learns shared bucket hashes scoped by channel, guild, and webhook major parameters', async () => {
		vi.useFakeTimers();
		const headers = {
			'content-type': 'application/json',
			'x-ratelimit-bucket': 'shared-hash',
			'x-ratelimit-limit': '1',
			'x-ratelimit-remaining': '0',
			'x-ratelimit-reset-after': '0.05',
		};
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response('{}', { headers }))
			.mockResolvedValueOnce(new Response('{}', { headers }))
			.mockResolvedValueOnce(new Response('{}', { headers }))
			.mockImplementation(
				async () =>
					new Response('{}', { headers: { 'content-type': 'application/json', 'x-ratelimit-bucket': 'shared-hash' } }),
			);
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const channelA = '100000000000000001';
		const channelB = '200000000000000002';

		await api.request('GET', `/channels/${channelA}/messages`);
		await api.request('GET', `/channels/${channelB}/messages`);
		await api.request('GET', `/channels/${channelA}/pins`);
		const queued = api.request('GET', `/channels/${channelA}/pins`);
		expect(fetchMock).toHaveBeenCalledTimes(3);

		await vi.advanceTimersByTimeAsync(51);
		await expect(queued).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(api.ratelimits.has(`shared-hash:channels:${channelA}`)).toBe(true);
		expect(api.ratelimits.has(`shared-hash:channels:${channelB}`)).toBe(true);

		for (const [url, bucket] of [
			['/guilds/100000000000000001/members', 'shared-hash:guilds:100000000000000001'],
			[
				'/webhooks/100000000000000001/webhook-token/messages/@original',
				'shared-hash:webhooks:100000000000000001:webhook-token',
			],
		] as const) {
			await api.request('GET', url, { auth: false });
			expect(api.ratelimits.has(bucket)).toBe(true);
		}
	});

	test('keeps interaction follow-ups for different tokens in separate learned buckets', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		const fetchMock = vi.fn<typeof fetch>(
			async () =>
				new Response('{}', {
					headers: {
						'content-type': 'application/json',
						'x-ratelimit-bucket': 'followup-hash',
						'x-ratelimit-limit': '1',
						'x-ratelimit-remaining': '0',
						'x-ratelimit-reset-after': '1',
					},
				}),
		);
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const applicationId = '100000000000000001';
		const tokenA = `aW50ZXJhY3Rpb246${'a'.repeat(70)}`;
		const tokenB = `aW50ZXJhY3Rpb246${'b'.repeat(70)}`;
		const followUp = (token: string) =>
			api.request('POST', `/webhooks/${applicationId}/${token}`, { auth: false, body: { content: 'follow-up' } });

		await followUp(tokenA);
		const otherInteraction = followUp(tokenB);
		await vi.advanceTimersByTimeAsync(0);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		await expect(otherInteraction).resolves.toEqual({});
		const bucketA = api.ratelimits.get(`followup-hash:webhooks:${applicationId}:${tokenA}`);
		const bucketB = api.ratelimits.get(`followup-hash:webhooks:${applicationId}:${tokenB}`);
		expect(bucketA).toBeDefined();
		expect(bucketB).toBeDefined();
		expect(bucketA).not.toBe(bucketB);

		const sameInteraction = followUp(tokenA);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1_001);
		await expect(sameInteraction).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	test('keeps an exhausted bucket serial when requests queue while a response is still settling', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		const fetchMock = vi.fn<typeof fetch>(async () => {
			await new Promise(resolve => setTimeout(resolve, 10));
			return new Response('{}', {
				headers: {
					'content-type': 'application/json',
					'x-ratelimit-limit': '1',
					'x-ratelimit-remaining': '0',
					'x-ratelimit-reset-after': '0.2',
				},
			});
		});
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		let releaseObserver: (() => void) | undefined;
		api.observe({
			onSuccess: () =>
				fetchMock.mock.calls.length === 1
					? new Promise<void>(resolve => {
							releaseObserver = resolve;
						})
					: undefined,
		});
		const url = '/channels/100000000000000001/messages' as const;

		const first = api.request('POST', url, { body: { content: '1' } });
		await vi.advanceTimersByTimeAsync(10);
		expect(releaseObserver).toBeDefined();
		const queued = [
			api.request('POST', url, { body: { content: '2' } }),
			api.request('POST', url, { body: { content: '3' } }),
		];
		releaseObserver?.();
		await expect(first).resolves.toEqual({});

		await vi.advanceTimersByTimeAsync(201);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(100);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(200);
		expect(fetchMock).toHaveBeenCalledTimes(3);
		await expect(Promise.all(queued)).resolves.toEqual([{}, {}]);
		expect(vi.getTimerCount()).toBe(0);
	});

	test('uses Retry-After when a 429 body is not JSON', async () => {
		vi.useFakeTimers();
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response('<html>rate limited</html>', {
					status: 429,
					headers: { 'retry-after': '0.002' },
				}),
			)
			.mockResolvedValueOnce(new Response('{}', { headers: { 'content-type': 'application/json' } }));
		vi.stubGlobal('fetch', fetchMock);
		const request = createApi().request('GET', '/channels/100000000000000001/messages');

		await vi.advanceTimersByTimeAsync(2);

		await expect(request).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test('prioritizes 429 retries ahead of queued requests and propagates retry failures', async () => {
		const bodies: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>(async (_input, init) => {
				bodies.push(JSON.parse(String(init?.body)).content);
				return bodies.length === 1
					? new Response('{"retry_after":0}', { status: 429, headers: { 'content-type': 'application/json' } })
					: new Response('{}', { headers: { 'content-type': 'application/json' } });
			}),
		);
		const api = createApi();
		const url = '/channels/100000000000000001/messages' as const;

		await Promise.all([
			api.request('POST', url, { body: { content: 'first' } }),
			api.request('POST', url, { body: { content: 'second' } }),
		]);
		expect(bodies).toEqual(['first', 'first', 'second']);

		const failingFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response('{"retry_after":0}', { status: 429, headers: { 'content-type': 'application/json' } }),
			)
			.mockResolvedValueOnce(
				new Response('{"code":50035,"message":"retry failed"}', {
					status: 400,
					statusText: 'Bad Request',
					headers: { 'content-type': 'application/json' },
				}),
			);
		vi.stubGlobal('fetch', failingFetch);

		await expect(createApi().request('GET', url)).rejects.toMatchObject({
			metadata: expect.objectContaining({ status: 400 }),
		});
		expect(failingFetch).toHaveBeenCalledTimes(2);
	});

	test('scopes a global 429 gate to the authentication identity', async () => {
		vi.useFakeTimers();
		let channelAttempts = 0;
		const paths: string[] = [];
		const fetchMock = vi.fn<typeof fetch>(async input => {
			const path = new URL(String(input)).pathname;
			paths.push(path);
			if (path.endsWith('/channels/100000000000000001/messages') && channelAttempts++ === 0) {
				return new Response('{"global":true,"retry_after":0.05}', {
					status: 429,
					headers: {
						'content-type': 'application/json',
						'x-ratelimit-global': 'true',
						'x-ratelimit-scope': 'global',
					},
				});
			}
			return new Response('{}', { headers: { 'content-type': 'application/json' } });
		});
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const limited = api.request('GET', '/channels/100000000000000001/messages');
		await vi.advanceTimersByTimeAsync(0);
		expect(api.globalBlock).toBe(true);

		const unauthenticated = api.request('GET', '/invites/code', { auth: false });
		const otherBot = api.request('GET', '/gateway/bot', { token: 'other-bot-token' });
		const sameBot = api.request('GET', '/users/@me');
		const interaction = api.request('POST', '/interactions/1/token/callback', {
			auth: false,
			body: { type: 1 },
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(paths.some(path => path.endsWith('/interactions/1/token/callback'))).toBe(true);
		expect(paths.some(path => path.endsWith('/invites/code'))).toBe(true);
		expect(paths.some(path => path.endsWith('/gateway/bot'))).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(paths.some(path => path.endsWith('/users/@me'))).toBe(false);

		await vi.advanceTimersByTimeAsync(50);

		await expect(Promise.all([limited, unauthenticated, otherBot, sameBot, interaction])).resolves.toEqual([
			{},
			{},
			{},
			{},
			{},
		]);
		expect(paths.some(path => path.endsWith('/users/@me'))).toBe(true);
		expect(api.globalBlock).toBe(false);
	});

	test('starts a global gate before awaiting rate-limit observers', async () => {
		vi.useFakeTimers();
		let releaseObserver: (() => void) | undefined;
		let attempts = 0;
		const fetchMock = vi.fn<typeof fetch>(async () => {
			if (attempts++ === 0) {
				return new Response('{"global":true,"retry_after":0.05}', {
					status: 429,
					headers: { 'content-type': 'application/json', 'x-ratelimit-global': 'true' },
				});
			}
			return new Response('{}', { headers: { 'content-type': 'application/json' } });
		});
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		api.observe({
			onRatelimit: () =>
				new Promise<void>(resolve => {
					releaseObserver = resolve;
				}),
		});

		const limited = api.request('GET', '/channels/100000000000000001/messages');
		await vi.advanceTimersByTimeAsync(0);
		expect(api.globalBlock).toBe(true);

		const queued = api.request('GET', '/users/@me');
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		releaseObserver?.();
		await vi.advanceTimersByTimeAsync(50);

		await expect(Promise.all([limited, queued])).resolves.toEqual([{}, {}]);
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	test('smart bucket parks without polling, wakes on refill, and waits for active callbacks', () => {
		vi.useFakeTimers();
		const now = 1_700_000_000_000;
		vi.setSystemTime(now);
		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

		const parked = new Bucket(1);
		const parkedDispatch = vi.fn((next: () => void) => next());
		parked.remaining = 0;
		parked.reset = now + 100;
		parked.resetAfter = 100;
		parked.triggerResetAfter();
		parked.push({ next: parkedDispatch, resolve: vi.fn(), reject: vi.fn() });
		expect(setTimeoutSpy).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(100);
		expect(parkedDispatch).not.toHaveBeenCalled();
		expect(setTimeoutSpy).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(1);
		expect(parkedDispatch).toHaveBeenCalledOnce();
		expect(setTimeoutSpy).toHaveBeenCalledTimes(2);
		vi.clearAllTimers();

		const refilled = new Bucket(1);
		const refilledDispatch = vi.fn((next: () => void) => next());
		refilled.remaining = 0;
		refilled.reset = Date.now() + 1_000;
		refilled.resetAfter = 100;
		refilled.triggerResetAfter();
		refilled.push({ next: refilledDispatch, resolve: vi.fn(), reject: vi.fn() });
		vi.advanceTimersByTime(149);
		expect(refilledDispatch).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(refilledDispatch).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);

		const active = new Bucket(1);
		let release: (() => void) | undefined;
		const firstDispatch = vi.fn((next: () => void) => {
			release = next;
		});
		const queuedDispatch = vi.fn((next: () => void) => next());
		active.push({ next: firstDispatch, resolve: vi.fn(), reject: vi.fn() });
		active.remaining = 0;
		active.reset = Date.now() + 1_000;
		active.resetAfter = 100;
		active.triggerResetAfter();
		active.push({ next: queuedDispatch, resolve: vi.fn(), reject: vi.fn() });
		vi.advanceTimersByTime(150);
		expect(queuedDispatch).not.toHaveBeenCalled();
		release?.();
		expect(queuedDispatch).toHaveBeenCalledOnce();
	});

	test('rejects a 429 without a valid retry delay and releases the bucket', async () => {
		const route = 'GET:/channels/100000000000000001/messages';
		const url = '/channels/100000000000000001/messages' as const;

		for (const retryAfter of ['not-a-number', String(Number.MAX_VALUE)]) {
			const api = createApi();
			const next = vi.fn();
			const reject = vi.fn();
			api.ratelimits.set(route, new Bucket(1));

			const result = await api.handle429(
				route,
				'GET',
				url,
				{},
				new Response('<html>rate limited</html>', {
					status: 429,
					headers: { 'retry-after': retryAfter },
				}),
				'<html>rate limited</html>',
				next,
				reject,
				Date.now(),
				url,
			);

			expect(result).toBe(false);
			expect(next).toHaveBeenCalledOnce();
			expect(reject).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_RETRY_AFTER' }));
		}
	});

	test.each([false, true])(
		'a malformed 429 keeps the webhook token out of diagnostics (bucket hash: %s)',
		async hash => {
			const api = createApi();
			const log = vi.fn();
			api.debugger = { debug: log, warn: log, info: log } as never;
			const token = 'w'.repeat(80);
			const headers = new Headers();
			if (hash) headers.set('x-ratelimit-bucket', 'shared');
			vi.stubGlobal('fetch', async () => new Response('rate limited', { status: 429, headers }));

			await expect(api.request('POST', `/webhooks/100000000000000001/${token}`, { auth: false })).rejects.toMatchObject(
				{
					code: 'INVALID_RETRY_AFTER',
					metadata: { route: '/webhooks/100000000000000001/:token' },
				},
			);
			expect(JSON.stringify(log.mock.calls)).not.toContain(token);
		},
	);

	test('keeps queued requests throttled when bucket counts are malformed', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response('{}', {
					headers: {
						'content-type': 'application/json',
						'x-ratelimit-limit': 'not-a-number',
						'x-ratelimit-remaining': 'not-a-number',
						'x-ratelimit-reset-after': '0.05',
					},
				}),
			)
			.mockResolvedValue(new Response('{}', { headers: { 'content-type': 'application/json' } }));
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const route = '/channels/100000000000000001/messages' as const;

		const first = api.request('GET', route);
		const queued = api.request('GET', route);
		await first;
		expect(fetchMock).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(50);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);
		await expect(queued).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test('honors an exhausted remaining count when its limit is malformed', () => {
		vi.useFakeTimers();
		const now = 1_700_000_000_000;
		vi.setSystemTime(now);
		const api = createApi();
		const route = 'GET:/channels/100000000000000001/messages';
		const bucket = new Bucket(10);
		const dispatch = vi.fn((next: () => void) => next());
		bucket.remaining = 8;
		bucket.reset = now + 100;
		api.ratelimits.set(route, bucket);

		api.setRatelimitsBucket(
			route,
			new Response('{}', {
				headers: {
					'x-ratelimit-limit': 'not-a-number',
					'x-ratelimit-remaining': '0',
				},
			}),
		);
		bucket.push({ next: dispatch, resolve: vi.fn(), reject: vi.fn() });

		expect(dispatch).not.toHaveBeenCalled();
		vi.advanceTimersByTime(100);
		expect(dispatch).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(dispatch).toHaveBeenCalledOnce();
	});

	test('caps a remaining count above the advertised limit', () => {
		const api = createApi();
		const route = 'GET:/channels/100000000000000001/messages';
		const bucket = new Bucket(1);
		api.ratelimits.set(route, bucket);

		api.setRatelimitsBucket(
			route,
			new Response('{}', {
				headers: {
					'x-ratelimit-limit': '2',
					'x-ratelimit-remaining': '99',
				},
			}),
		);

		expect(bucket.limit).toBe(2);
		expect(bucket.remaining).toBe(2);
	});

	test('clamps oversized reset timers and preserves malformed absolute resets', () => {
		const route = 'GET:/channels/100000000000000001/messages';
		const now = 1_700_000_000_000;
		const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example', smartBucket: true });
		const bucket = new Bucket(1);
		bucket.remaining = 0;
		bucket.reset = now + 100;
		api.ratelimits.set(route, bucket);

		api.setRatelimitsBucket(
			route,
			new Response('{}', {
				headers: {
					'x-ratelimit-limit': '1',
					'x-ratelimit-remaining': '0',
					'x-ratelimit-reset-after': String(Number.MAX_VALUE),
				},
			}),
		);
		expect(bucket.resetAfter).toBe(0);

		api.setResetBucket(
			route,
			new Response('{}', { headers: { 'x-ratelimit-reset': 'not-a-number' } }),
			now,
			Number.NaN,
		);
		expect(bucket.reset).toBe(now + 100);

		api.setResetBucket(
			route,
			new Response('{}', { headers: { 'x-ratelimit-reset': String(Number.MAX_SAFE_INTEGER) } }),
			now,
			Number.NaN,
		);
		expect(bucket.reset).toBe(now + 2_147_483_646);
	});
});

const snowflake = (index: number) => `1${String(index).padStart(17, '0')}`;
const interactionToken = (index: number) => `aW50ZXJhY3Rpb246${String(index).padStart(4, '0')}${'x'.repeat(80)}`;

function deferredFetch(headers: Record<string, string> = {}) {
	const pending: (() => void)[] = [];
	const fetchMock = vi.fn<typeof fetch>(
		() =>
			new Promise(resolve => {
				pending.push(() =>
					resolve(new Response('{}', { headers: { 'content-type': 'application/json', ...headers } })),
				);
			}),
	);
	vi.stubGlobal('fetch', fetchMock);
	return { fetchMock, pending };
}

describe('REST bucket keying and retention', () => {
	test('sends interaction callbacks for different interactions concurrently and keeps no bucket for them', async () => {
		const { fetchMock, pending } = deferredFetch({
			'x-ratelimit-bucket': 'callback-hash',
			'x-ratelimit-limit': '5',
			'x-ratelimit-remaining': '4',
			'x-ratelimit-reset-after': '1',
		});
		const api = createApi();

		const acks = [0, 1, 2].map(index =>
			api.request('POST', `/interactions/${snowflake(index)}/${interactionToken(index)}/callback`, {
				auth: false,
				body: { type: 5 },
			}),
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		for (const settle of pending) settle();

		await expect(Promise.all(acks)).resolves.toEqual([{}, {}, {}]);
		expect(api.ratelimits.size).toBe(0);
	});

	test('retries a burst callback after a 429 and a 503 without bucket state', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ retry_after: 0.001, global: false }), {
					status: 429,
					headers: { 'content-type': 'application/json', 'x-ratelimit-scope': 'shared' },
				}),
			)
			.mockResolvedValueOnce(new Response('unavailable', { status: 503, statusText: 'Service Unavailable' }))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example', debug: true });
		api.debugger = { debug() {}, info() {}, warn() {}, error() {} } as never;

		await expect(
			api.request('POST', `/interactions/${snowflake(1)}/${interactionToken(1)}/callback`, {
				auth: false,
				body: { type: 5 },
			}),
		).resolves.toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(api.ratelimits.size).toBe(0);
	});

	test('does not serialize GET guild channels across guilds before or after learning a bucket hash', async () => {
		const { fetchMock, pending } = deferredFetch({
			'x-ratelimit-bucket': 'guild-channels',
			'x-ratelimit-limit': '10',
			'x-ratelimit-remaining': '9',
			'x-ratelimit-reset-after': '10',
		});
		const api = createApi();
		const fetchBoth = () => [1, 2].map(guild => api.request('GET', `/guilds/${snowflake(guild)}/channels`));

		const first = fetchBoth();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		for (const settle of pending.splice(0)) settle();
		await Promise.all(first);

		const second = fetchBoth();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
		for (const settle of pending.splice(0)) settle();
		await Promise.all(second);
		expect(api.ratelimits.get(`guild-channels:guilds:${snowflake(1)}`)).toBeDefined();
		expect(api.ratelimits.get(`guild-channels:guilds:${snowflake(1)}`)).not.toBe(
			api.ratelimits.get(`guild-channels:guilds:${snowflake(2)}`),
		);
	});

	test('sweeps idle buckets and their aliases after reset, and a later request on that route still works', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		const fetchMock = vi.fn<typeof fetch>(
			async () =>
				new Response('{}', {
					headers: {
						'content-type': 'application/json',
						'x-ratelimit-bucket': 'followup',
						'x-ratelimit-limit': '5',
						'x-ratelimit-remaining': '4',
						'x-ratelimit-reset-after': '1',
					},
				}),
		);
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();
		const followUp = (index: number) =>
			api.request('PATCH', `/webhooks/${snowflake(0)}/${interactionToken(index)}/messages/@original`, {
				auth: false,
				body: {},
			});
		const aliases = () => [...(api as unknown as { bucketAliases: Map<string, string> }).bucketAliases.keys()];

		for (let index = 0; index < 20; index++) await followUp(index);
		expect(api.ratelimits.size).toBe(40);
		expect(aliases()).toHaveLength(20);

		await vi.advanceTimersByTimeAsync(130_000);
		await followUp(999);
		expect([...api.ratelimits.keys()].every(key => key.includes(interactionToken(999)))).toBe(true);
		expect(aliases().every(key => key.includes(interactionToken(999)))).toBe(true);

		await expect(followUp(0)).resolves.toEqual({});
		expect(api.ratelimits.has(`followup:webhooks:${snowflake(0)}:${interactionToken(0)}`)).toBe(true);
	});

	test('a sweep keeps buckets with parked, queued, or in-flight work', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		let releaseInFlight: (() => void) | undefined;
		const fetchMock = vi.fn<typeof fetch>(async input => {
			if (new URL(String(input)).pathname.includes(snowflake(3))) {
				await new Promise<void>(resolve => {
					releaseInFlight = resolve;
				});
				return new Response('{}', { headers: { 'content-type': 'application/json' } });
			}
			return new Response('{}', {
				headers: {
					'content-type': 'application/json',
					'x-ratelimit-bucket': 'slow',
					'x-ratelimit-limit': '1',
					'x-ratelimit-remaining': '0',
					'x-ratelimit-reset-after': '200',
				},
			});
		});
		vi.stubGlobal('fetch', fetchMock);
		const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example', timeout: 0 });
		const parkedUrl = `/channels/${snowflake(1)}/messages` as const;

		await api.request('POST', parkedUrl, { body: {} });
		const queued = api.request('POST', parkedUrl, { body: {} });
		const inFlight = api.request('GET', `/channels/${snowflake(3)}/messages`);
		await vi.advanceTimersByTimeAsync(130_000);
		await api.request('GET', `/channels/${snowflake(2)}/messages`);

		expect(api.ratelimits.has(`slow:channels:${snowflake(1)}`)).toBe(true);
		expect(api.ratelimits.has(`GET:/channels/${snowflake(3)}/messages:channels:${snowflake(3)}`)).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(3);

		releaseInFlight?.();
		await expect(inFlight).resolves.toEqual({});
		await vi.advanceTimersByTimeAsync(71_000);
		await expect(queued).resolves.toEqual({});
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	test('bucketSweepInterval: 0 keeps idle buckets', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_700_000_000_000);
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })),
		);
		const api = new ApiHandler({ token: 'bot-token', domain: 'https://discord.example', bucketSweepInterval: 0 });

		await api.request('GET', `/channels/${snowflake(1)}/messages`);
		await vi.advanceTimersByTimeAsync(600_000);
		await api.request('GET', `/channels/${snowflake(2)}/messages`);

		expect(api.ratelimits.has(`GET:/channels/${snowflake(1)}/messages:channels:${snowflake(1)}`)).toBe(true);
	});

	test('a cancelled entry behind an in-flight request does not wedge its bucket', () => {
		vi.useFakeTimers();
		const bucket = new Bucket(10);
		const sent: string[] = [];
		let releaseA: (() => void) | undefined;
		bucket.push({
			next: (next: () => void) => {
				sent.push('A');
				releaseA = next;
			},
			resolve: vi.fn(),
			reject: vi.fn(),
		});
		const cancelled: Bucket['queue'][number] = {
			next: (next: () => void) => {
				sent.push('B');
				next();
			},
			resolve: vi.fn(),
			reject: vi.fn(),
		};
		bucket.push(cancelled);
		cancelled.cancelled = true;

		releaseA?.();
		bucket.push({
			next: (next: () => void) => {
				sent.push('C');
				next();
			},
			resolve: vi.fn(),
			reject: vi.fn(),
		});

		expect(sent).toEqual(['A', 'C']);
		expect(bucket.remaining).toBe(8);
		expect(bucket.processing).toBe(false);
	});

	test('aborting a queued request rejects it, never sends it, and keeps the bucket moving', async () => {
		const { fetchMock, pending } = deferredFetch();
		const api = createApi();
		const url = `/channels/${snowflake(1)}/messages` as const;
		const controller = new AbortController();
		const reason = new Error('caller gave up');

		const first = api.request('POST', url, { body: { content: 'A' } });
		const cancelled = api.request('POST', url, { body: { content: 'B' }, signal: controller.signal });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		controller.abort(reason);
		await expect(cancelled).rejects.toBe(reason);

		pending.shift()!();
		await expect(first).resolves.toEqual({});
		const later = api.request('POST', url, { body: { content: 'C' } });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		pending.shift()!();
		await expect(later).resolves.toEqual({});
		expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).content)).toEqual(['A', 'C']);
	});
});
