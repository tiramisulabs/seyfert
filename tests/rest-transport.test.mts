import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiHandler } from '../src/api/api';
import {
	AutoModerationRule,
	AutoModerationRuleEventType,
	AutoModerationRuleTriggerType,
	BaseChannel,
	ChannelType,
	Client,
	GuildEmoji,
	GuildMember,
	VoiceChannel,
	WebhookChannelMethods,
} from '../src/index';

function createApi() {
	return new ApiHandler({
		domain: 'https://discord.example',
		token: 'handler-token',
	});
}

function jsonResponse(value: unknown, contentType = 'application/json; charset=utf-8') {
	return new Response(JSON.stringify(value), { headers: { 'content-type': contentType } });
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

/** A fetch that never answers on its own and fails like a runtime would once its signal aborts. */
function stalledFetch(stallBody = false) {
	const fetchMock = vi.fn<typeof fetch>(
		(_input, init) =>
			new Promise((resolve, reject) => {
				const signal = init?.signal;
				if (!stallBody) {
					// Some runtimes reject with a generic AbortError instead of the signal's reason.
					signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
					return;
				}
				const body = new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('{"partial":'));
						signal?.addEventListener('abort', () => controller.error(signal.reason));
					},
				});
				resolve(new Response(body, { headers: { 'content-type': 'application/json' } }));
			}),
	);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

describe('Discord REST transport', () => {
	test('decodes documented JSON primitives, problem+json, text, binary, and empty responses', async () => {
		const bytes = new Uint8Array([137, 80, 78, 71, 0, 255]);
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(jsonResponse(false))
			.mockResolvedValueOnce(jsonResponse(null))
			.mockResolvedValueOnce(jsonResponse({ detail: 'problem' }, 'application/problem+json'))
			.mockResolvedValueOnce(new Response('id,name\n1,Seyfert', { headers: { 'content-type': 'text/csv' } }))
			.mockResolvedValueOnce(new Response(bytes, { headers: { 'content-type': 'image/png' } }))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();

		await expect(api.request('GET', '/users/@me')).resolves.toBe(false);
		await expect(api.request('GET', '/users/@me')).resolves.toBeNull();
		await expect(api.request('GET', '/responses/problem')).resolves.toEqual({ detail: 'problem' });
		await expect(api.request('GET', '/applications/1/entitlements')).resolves.toBe('id,name\n1,Seyfert');
		const binary = await api.request('GET', '/guilds/1/widget.png');
		expect([...new Uint8Array(binary as ArrayBuffer)]).toEqual([...bytes]);
		await expect(api.request('DELETE', '/channels/1/messages/2')).resolves.toBeUndefined();
	});

	test('serializes top-level arrays required by bulk command routes', async () => {
		const body = [{ name: 'ping' }] as const;
		const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
		vi.stubGlobal('fetch', fetchMock);

		await createApi().request('PUT', '/applications/1/commands', { body });

		expect(fetchMock.mock.calls[0]![1]?.body).toBe(JSON.stringify(body));
	});

	test('omits nullish query values, repeats arrays, and preserves an existing query', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
		vi.stubGlobal('fetch', fetchMock);

		await createApi().request('GET', '/invites/code?existing=1', {
			query: {
				absent: null,
				enabled: false,
				tag: ['a', null, 'b'],
			},
		});

		const sent = new URL(String(fetchMock.mock.calls[0]![0]));
		expect(sent.searchParams.get('existing')).toBe('1');
		expect(sent.searchParams.getAll('tag')).toEqual(['a', 'b']);
		expect(sent.searchParams.get('enabled')).toBe('false');
		expect(sent.searchParams.has('absent')).toBe(false);
	});

	test('rejects scalar JSON errors and advances the route bucket', async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response('123', {
					status: 400,
					statusText: 'Bad Request',
					headers: { 'content-type': 'application/json' },
				}),
			)
			.mockResolvedValueOnce(jsonResponse({ ok: true }));
		vi.stubGlobal('fetch', fetchMock);
		const api = createApi();

		const failed = api.request('GET', '/users/@me');
		const next = api.request('GET', '/users/@me');

		await expect(failed).rejects.toMatchObject({ metadata: expect.objectContaining({ status: 400 }) });
		await expect(next).resolves.toEqual({ ok: true });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

describe('REST deadlines and cancellation', () => {
	test('times out a stalled request by default, reports it once, and lets the bucket continue', async () => {
		vi.useFakeTimers();
		const fetchMock = stalledFetch();
		const stall = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation(async () => jsonResponse({ ok: true })).mockImplementationOnce(stall);
		const api = createApi();
		const onFail = vi.fn();
		api.observe({ onFail });
		const url = '/channels/100000000000000001/messages' as const;

		const stalled = api.request('POST', url, { body: { content: 'A' } });
		const stalledResult = stalled.catch(error => error);
		const queued = api.request('POST', url, { body: { content: 'B' } });
		await vi.advanceTimersByTimeAsync(29_999);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1);
		const timeoutError = await stalledResult;
		expect(timeoutError).toMatchObject({
			name: 'SeyfertError',
			code: 'API_REQUEST_TIMEOUT',
			metadata: expect.objectContaining({ method: 'POST', route: url, timeout: 30_000 }),
		});
		// Only the masked route is reported; a raw URL could carry a webhook or interaction token.
		expect((timeoutError as { metadata: object }).metadata).not.toHaveProperty('url');
		await expect(queued).resolves.toEqual({ ok: true });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(onFail).toHaveBeenCalledOnce();
		expect(onFail.mock.calls[0]![0]).toMatchObject({
			error: expect.objectContaining({ code: 'API_REQUEST_TIMEOUT' }),
			statusCode: undefined,
		});
		expect(vi.getTimerCount()).toBe(0);
	});

	test('times out a stalled response body and reports the received status', async () => {
		vi.useFakeTimers();
		stalledFetch(true);
		const api = createApi();
		const onFail = vi.fn();
		api.observe({ onFail });

		const stalled = api.request('GET', '/users/@me', { timeout: 1_000 }).catch(error => error);
		await vi.advanceTimersByTimeAsync(1_000);

		expect(await stalled).toMatchObject({
			code: 'API_REQUEST_TIMEOUT',
			metadata: expect.objectContaining({ timeout: 1_000 }),
		});
		expect(onFail.mock.calls[0]![0]).toMatchObject({ statusCode: 200 });
	});

	test('timeout: 0 disables the deadline per handler and per request, and a per-request value wins', async () => {
		vi.useFakeTimers();
		const fetchMock = stalledFetch();
		const disabled = new ApiHandler({ domain: 'https://discord.example', token: 'handler-token', timeout: 0 });
		const perRequest = new ApiHandler({ domain: 'https://discord.example', token: 'handler-token', timeout: 1_000 });
		const settled = vi.fn();

		void disabled.request('GET', '/users/@me').then(settled, settled);
		void perRequest.request('GET', '/users/@me', { timeout: 0 }).then(settled, settled);
		await vi.advanceTimersByTimeAsync(600_000);
		expect(settled).not.toHaveBeenCalled();
		expect(fetchMock.mock.calls.map(([, init]) => init?.signal)).toEqual([undefined, undefined]);

		const shorter = perRequest.request('GET', '/gateway/bot', { timeout: 50 }).catch(error => error);
		await vi.advanceTimersByTimeAsync(50);
		expect(await shorter).toMatchObject({ code: 'API_REQUEST_TIMEOUT' });
	});

	test('rejects timeouts that are not a valid timer delay', async () => {
		expect(() => new ApiHandler({ token: 'handler-token', timeout: -1 })).toThrow(
			expect.objectContaining({ code: 'BAD_OPTION' }),
		);
		expect(() => new ApiHandler({ token: 'handler-token', bucketSweepInterval: Number.NaN })).toThrow(
			expect.objectContaining({ code: 'BAD_OPTION' }),
		);
		const fetchMock = vi.fn<typeof fetch>();
		vi.stubGlobal('fetch', fetchMock);
		await expect(createApi().request('GET', '/users/@me', { timeout: Number.POSITIVE_INFINITY })).rejects.toMatchObject(
			{
				code: 'BAD_OPTION',
			},
		);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test('aborting an in-flight request rejects with the signal reason and releases its slot', async () => {
		const fetchMock = stalledFetch();
		const stall = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation(async () => jsonResponse({ ok: true })).mockImplementationOnce(stall);
		const api = createApi();
		const controller = new AbortController();
		const reason = new Error('caller gave up');
		const url = '/channels/100000000000000001/messages' as const;

		const aborted = api.request('GET', url, { signal: controller.signal });
		const queued = api.request('GET', url);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		controller.abort(reason);

		await expect(aborted).rejects.toBe(reason);
		await expect(queued).resolves.toEqual({ ok: true });
		await expect(api.request('GET', url, { signal: controller.signal })).rejects.toBe(reason);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test('a workerProxy request forwards its timeout, keeps the signal out of IPC, and honors it locally', async () => {
		vi.useFakeTimers();
		const api = createApi();
		const sent: unknown[] = [];
		api.options.workerProxy = true;
		api.workerPromises = new Map();
		api.workerData = { workerId: 0 } as never;
		(api as unknown as { sendMessage(body: unknown): void }).sendMessage = body => sent.push(structuredClone(body));
		const controller = new AbortController();
		const reason = new Error('caller gave up');

		const request = api.request('GET', '/users/@me', { timeout: 5_000, signal: controller.signal });
		expect(sent).toEqual([
			expect.objectContaining({ type: 'WORKER_API_REQUEST', requestOptions: { auth: true, timeout: 5_000 } }),
		]);
		controller.abort(reason);

		await expect(request).rejects.toBe(reason);
		expect(api.workerPromises.size).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	test('a workerProxy request waits past the worker window for a longer per-call deadline', async () => {
		vi.useFakeTimers();
		const api = createApi();
		api.options.workerProxy = true;
		api.workerPromises = new Map();
		api.workerData = { workerId: 0 } as never;
		(api as unknown as { sendMessage(body: unknown): void }).sendMessage = () => {};

		const request = api.request('POST', '/channels/100000000000000001/messages', { timeout: 120_000 });
		const result = request.catch(error => error);
		// The manager may still run a 120s attempt, so the worker's 60s liveness window must not reject first.
		await vi.advanceTimersByTimeAsync(120_000);
		expect(api.workerPromises.size).toBe(1);

		await vi.advanceTimersByTimeAsync(60_000);
		expect(await result).toMatchObject({ code: 'WORKER_TIMEOUT' });
		expect(api.workerPromises.size).toBe(0);
	});
});

describe('audit log reasons', () => {
	const guildId = '100000000000000001';
	const channelId = '200000000000000002';
	const memberId = '300000000000000003';
	const roleId = '400000000000000004';
	const soundId = '500000000000000005';
	const reason = 'audit';

	const responses: Record<string, unknown> = {
		[`POST /guilds/${guildId}/emojis`]: { id: '600000000000000006', name: 'emoji', roles: [] },
		[`POST /guilds/${guildId}/channels`]: {
			id: channelId,
			type: ChannelType.GuildText,
			guild_id: guildId,
			name: 'channel',
			permission_overwrites: [],
		},
		[`POST /guilds/${guildId}/auto-moderation/rules`]: {
			id: '700000000000000007',
			guild_id: guildId,
			name: 'rule',
			creator_id: memberId,
			event_type: AutoModerationRuleEventType.MessageSend,
			trigger_type: AutoModerationRuleTriggerType.Keyword,
			trigger_metadata: {},
			actions: [],
			enabled: true,
			exempt_roles: [],
			exempt_channels: [],
		},
		[`POST /channels/${channelId}/webhooks`]: {
			id: '800000000000000008',
			type: 1,
			channel_id: channelId,
			name: 'hook',
		},
	};

	function createClient() {
		const client = new Client();
		client.setServices({ cache: { disabledCache: true } });
		const request = vi
			.spyOn(client.rest, 'request')
			.mockImplementation(async (method, url) => responses[`${method} ${url}`] as never);
		return { client, request };
	}

	const member = (client: Client) =>
		new GuildMember(client, { roles: [] } as never, { id: memberId } as never, guildId);
	const image = { data: Buffer.from([137, 80, 78, 71]), type: 'buffer' } as const;
	const channelBody = { name: 'channel', type: ChannelType.GuildText } as const;
	const ruleBody = {
		name: 'rule',
		event_type: AutoModerationRuleEventType.MessageSend,
		trigger_type: AutoModerationRuleTriggerType.Keyword,
		actions: [],
	};
	const roleRoute = `/guilds/${guildId}/members/${memberId}/roles/${roleId}`;
	const emojiRoute = `/guilds/${guildId}/emojis`;
	const channelRoute = `/guilds/${guildId}/channels`;
	const ruleRoute = `/guilds/${guildId}/auto-moderation/rules`;
	const voiceStatusRoute = `/channels/${channelId}/voice-status`;
	const webhookRoute = `/channels/${channelId}/webhooks`;
	const cases: [name: string, method: string, route: string, call: (client: Client) => Promise<unknown>][] = [
		['members.addRole', 'PUT', roleRoute, c => c.members.addRole(guildId, memberId, roleId, reason)],
		['members.removeRole', 'DELETE', roleRoute, c => c.members.removeRole(guildId, memberId, roleId, reason)],
		['GuildMember#roles.add', 'PUT', roleRoute, c => member(c).roles.add(roleId, reason)],
		['GuildMember#roles.remove', 'DELETE', roleRoute, c => member(c).roles.remove(roleId, reason)],
		[
			'GuildMember.methods.addRole',
			'PUT',
			roleRoute,
			c => GuildMember.methods({ client: c, guildId }).addRole(memberId, roleId, reason),
		],
		[
			'GuildMember.methods.removeRole',
			'DELETE',
			roleRoute,
			c => GuildMember.methods({ client: c, guildId }).removeRole(memberId, roleId, reason),
		],
		['emojis.create', 'POST', emojiRoute, c => c.emojis.create(guildId, { name: 'emoji', image }, reason)],
		[
			'GuildEmoji.methods.create',
			'POST',
			emojiRoute,
			c => GuildEmoji.methods({ client: c, guildId }).create({ name: 'emoji', image }, reason),
		],
		['guilds.channels.create', 'POST', channelRoute, c => c.guilds.channels.create(guildId, channelBody, reason)],
		[
			'BaseChannel.allMethods.create',
			'POST',
			channelRoute,
			c => BaseChannel.allMethods({ client: c, guildId }).create(channelBody, reason),
		],
		['guilds.moderation.create', 'POST', ruleRoute, c => c.guilds.moderation.create(guildId, ruleBody, reason)],
		[
			'AutoModerationRule.methods.create',
			'POST',
			ruleRoute,
			c => AutoModerationRule.methods({ client: c, guildId }).create(ruleBody, reason),
		],
		['channels.setVoiceStatus', 'PUT', voiceStatusRoute, c => c.channels.setVoiceStatus(channelId, 'live', reason)],
		[
			'VoiceChannel#setVoiceStatus',
			'PUT',
			voiceStatusRoute,
			c =>
				new VoiceChannel(c, {
					id: channelId,
					type: ChannelType.GuildVoice,
					guild_id: guildId,
					name: 'voice',
				} as never).setVoiceStatus('live', reason),
		],
		[
			'soundboards.create',
			'POST',
			`/guilds/${guildId}/soundboard-sounds`,
			c => c.soundboards.create(guildId, { name: 'sound', sound: 'data:audio/ogg;base64,' }, reason),
		],
		[
			'soundboards.edit',
			'PATCH',
			`/guilds/${guildId}/soundboard-sounds/${soundId}`,
			c => c.soundboards.edit(guildId, soundId, { name: 'sound' }, reason),
		],
		['webhooks.create', 'POST', webhookRoute, c => c.webhooks.create(channelId, { name: 'hook' }, reason)],
		[
			'WebhookChannelMethods.channel.create',
			'POST',
			webhookRoute,
			c => WebhookChannelMethods.channel({ client: c, channelId }).create({ name: 'hook' }, reason),
		],
	];

	test.each(cases)('%s forwards the audit log reason', async (_name, method, route, call) => {
		const { client, request } = createClient();

		await call(client);

		expect(request).toHaveBeenCalledOnce();
		expect(request).toHaveBeenCalledWith(method, route, expect.objectContaining({ reason }));
	});

	test('a shorter reason reaches Discord as a URI-encoded X-Audit-Log-Reason header', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', fetchMock);
		const client = new Client();
		client.setServices({ rest: createApi() });
		const auditReason = 'spam: añadido/quitado 100%';

		await client.members.addRole(guildId, memberId, roleId, auditReason);

		expect(fetchMock).toHaveBeenCalledOnce();
		const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers);
		expect(headers.get('X-Audit-Log-Reason')).toBe(encodeURIComponent(auditReason));
	});
});
