import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	BaseCommand,
	BaseResource,
	type Cache,
	Client,
	Command,
	ComponentCommand,
	createMiddleware,
	createPlugin,
	createSharedKey,
	EventHandler,
	type GatewayDispatchPayload,
	GatewayIntentBits,
	GatewayOpcodes,
	type GatewaySendPayload,
	ModalCommand,
	PluginOrder,
	runPluginCommandObservers,
	runPluginHooks,
	WorkerClient,
} from '../src';
import { BaseClient } from '../src/client/base';
import { ShardManager } from '../src/websocket';

function runtimeConfig() {
	return {
		token: Buffer.from('bot').toString('base64'),
		locations: { base: '' },
		intents: 0,
	};
}

function gatewayInfo() {
	return {
		session_start_limit: {
			max_concurrency: 1,
			remaining: 1000,
			reset_after: 0,
			total: 1000,
		},
		shards: 1,
		url: 'wss://gateway.discord.gg',
	};
}

function createBaseClient(plugins = [] as NonNullable<ConstructorParameters<typeof BaseClient>[0]>['plugins']) {
	return new BaseClient({ getRC: runtimeConfig, plugins });
}

function createGatewayClient(plugins = [] as NonNullable<ConstructorParameters<typeof Client>[0]>['plugins']) {
	const client = new Client({ getRC: runtimeConfig, plugins });
	(client as unknown as { gateway: unknown }).gateway = {};
	return client;
}

async function flushMicrotasks(count = 3) {
	for (let i = 0; i < count; i++) await Promise.resolve();
}

function runGatewayPacket(client: Client, packet: GatewayDispatchPayload, shardId = 0) {
	return (
		client as unknown as {
			onPacket(shardId: number, packet: GatewayDispatchPayload): Promise<GatewayDispatchPayload | null>;
		}
	).onPacket(shardId, packet);
}

function setWorkerData(client: WorkerClient, workerId = 1) {
	client.setWorkerData({
		compress: false,
		debug: false,
		info: gatewayInfo(),
		intents: 0,
		mode: 'custom',
		path: '',
		resharding: false,
		shards: [],
		token: 'token',
		totalShards: 1,
		totalWorkers: 1,
		workerId,
		workerProxy: false,
	});
}

class PluginPing extends Command {
	name = 'plugin-ping';
	description = 'Plugin ping';
	run() {}
}

class DuplicatePing extends Command {
	name = 'plugin-ping';
	description = 'Duplicate ping';
	run() {}
}

class GlobalEcho extends Command {
	name = 'global-echo';
	description = 'Global echo';
	run() {}
}

class GuildOnly extends Command {
	name = 'guild-only';
	description = 'Guild only';
	run() {}
}

function captureCommandUploads(client: BaseClient) {
	const uploaded: unknown[] = [];
	client.rest = {
		proxy: {
			applications: (applicationId: string) => ({
				commands: {
					put: (data: unknown) => uploaded.push({ applicationId, data, scope: 'global' }),
				},
				guilds: (guildId: string) => ({
					commands: {
						put: (data: unknown) => uploaded.push({ applicationId, data, guildId, scope: 'guild' }),
					},
				}),
			}),
		},
	} as never;
	return { uploaded };
}

class PluginButton extends ComponentCommand {
	componentType = 'Button' as const;
	customId = 'plugin-button';
	run() {}
}

class PluginModal extends ModalCommand {
	customId = 'plugin-modal';
	run() {}
}

class HandlerCommand extends Command {
	name = 'handler-command';
	description = 'Handler command';
	run() {}
}

class HandlerInstanceCommand extends Command {
	name = 'handler-instance-command';
	description = 'Handler instance command';
	run() {}
}

class PluginCacheResource extends BaseResource<{ id: string }, { id: string }> {
	namespace = 'plugin-resource';
}

const tempDirs: string[] = [];

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
	delete (globalThis as { __SeyfertReloadCommandBase?: unknown }).__SeyfertReloadCommandBase;
	delete (globalThis as { __SeyfertReloadComponentBase?: unknown }).__SeyfertReloadComponentBase;
	delete (globalThis as { __SeyfertReloadModalBase?: unknown }).__SeyfertReloadModalBase;
});

describe('plugin api v3', () => {
	test('expands imports before importers and dedupes the same instance', () => {
		const storage = createPlugin({ name: 'storage' });
		const economy = createPlugin({ name: 'economy', imports: [storage] });
		const client = createBaseClient([economy, storage]);

		expect(client.plugins.map(plugin => plugin.name)).toEqual(['storage', 'economy']);
		expect(client.plugins.resolved.map(plugin => plugin.name)).toEqual(['storage', 'economy']);
	});

	test('throws when different plugin instances share a name', () => {
		const first = createPlugin({ name: 'same' });
		const second = createPlugin({ name: 'same' });

		expect(() => createBaseClient([first, second])).toThrow(/same/);
	});

	test('runs register in resolved order before setup and applies option fragments', async () => {
		const calls: string[] = [];
		const imported = createPlugin({ name: 'imported', register: () => calls.push('register imported') });
		const parent = createPlugin({
			name: 'parent',
			imports: [imported],
			register(api) {
				calls.push('register parent');
				api.options.set({ allowedMentions: { parse: [] } });
			},
			setup: (() => calls.push('setup parent')) as () => void,
		});
		const client = createBaseClient([parent]);

		await client.start();

		expect(calls).toEqual(['register imported', 'register parent', 'setup parent']);
		expect(client.options.allowedMentions).toEqual({ parse: [] });
	});

	test('resolves worker gateway intents after setup-scoped plugin contributions', async () => {
		const messages: unknown[] = [];
		const plugin = createPlugin({
			name: 'worker-intents',
			setup(_client, api) {
				api?.gateway.addIntents('Guilds');
			},
		});
		const client = new WorkerClient({
			getRC: runtimeConfig,
			plugins: [plugin],
			postMessage: body => messages.push(body),
		});
		client.setWorkerData({
			compress: false,
			debug: false,
			info: gatewayInfo(),
			intents: GatewayIntentBits.GuildMembers,
			mode: 'custom',
			path: '',
			resharding: false,
			shards: [],
			token: 'token',
			totalShards: 1,
			totalWorkers: 1,
			workerId: 1,
			workerProxy: false,
		});

		await client.start();

		expect(client.workerData.intents & GatewayIntentBits.GuildMembers).toBe(GatewayIntentBits.GuildMembers);
		expect(client.workerData.intents & GatewayIntentBits.Guilds).toBe(GatewayIntentBits.Guilds);
		expect(messages[0]).toEqual({ type: 'WORKER_START', workerId: 1 });
	});

	test('cleans setup-scoped options defaults wrappers and intents after setup failure', async () => {
		const plugin = createPlugin({
			name: 'setup-failure-cleanup',
			setup(_client, api) {
				api?.options.set({ allowedMentions: { parse: [] } });
				api?.commands.defaults({ props: { leaked: true } });
				api?.gateway.addIntents('Guilds');
				api?.autocomplete.wrap((_payload, next) => next());
				api?.gateway.wrapSendPayload(({ payload }) => payload);
				api?.gateway.onDispatch((packet, next) => next(packet));
				throw new Error('setup boom');
			},
		});
		const client = createBaseClient([plugin]);

		await expect(client.start()).rejects.toThrow(/setup boom/);

		expect(client.options.allowedMentions).toBeUndefined();
		expect(client.options.commands?.defaults?.props).toBeUndefined();
		expect(client.cache.intents & GatewayIntentBits.Guilds).toBe(0);
		expect(client.pluginRegistry.autocompleteWrappers).toHaveLength(0);
		expect(client.pluginRegistry.gatewaySendPayloadWrappers).toHaveLength(0);
		expect(client.pluginRegistry.gatewayDispatchInterceptors).toHaveLength(0);
		expect(client.pluginRegistry.gatewayIntents).toHaveLength(0);
		expect(client.pluginRegistry.pluginDefaults).toHaveLength(0);
	});

	test('treats false as a terminal veto for only the current plugin command', async () => {
		const firstTransformer: string[] = [];
		const secondTransformer: string[] = [];
		const plugin = createPlugin({
			name: 'command-veto',
			register(api) {
				api.commands.add(PluginPing, HandlerCommand);
				api.handlers.transform(
					command => {
						firstTransformer.push(command.name);
						if (command.name === 'plugin-ping') return false;
						return undefined;
					},
					{ kinds: ['command'] },
				);
				api.handlers.transform(
					command => {
						secondTransformer.push(command.name);
					},
					{ kinds: ['command'] },
				);
			},
		});
		const client = createBaseClient([plugin]);
		client.loadCommands = async () => {
			client.commands.values = [];
		};

		await client.start();

		expect(firstTransformer).toEqual(['plugin-ping', 'handler-command']);
		expect(secondTransformer).toEqual(['handler-command']);
		expect(client.commands.values.map(command => command.name)).toEqual(['handler-command']);
	});

	test('keeps undefined results and continues with compatible replacements', async () => {
		const replacement = new HandlerInstanceCommand();
		let original: object | undefined;
		const preservedInstances: boolean[] = [];
		const observed: Command[] = [];
		const plugin = createPlugin({
			name: 'command-replacement',
			register(api) {
				api.commands.add(PluginPing);
				api.handlers.transform(
					command => {
						original = command;
					},
					{ kinds: ['command'] },
				);
				api.handlers.transform(
					command => {
						preservedInstances.push(command === original);
						return replacement;
					},
					{ kinds: ['command'] },
				);
				api.handlers.transform(
					command => {
						if (command instanceof Command) observed.push(command);
					},
					{ kinds: ['command'] },
				);
			},
		});
		const client = createBaseClient([plugin]);
		client.loadCommands = async () => {
			client.commands.values = [];
		};

		await client.start();

		expect(preservedInstances).toEqual([true]);
		expect(observed).toEqual([replacement]);
		expect(client.commands.values).toEqual([replacement]);
	});

	test('omits vetoed plugin components and modals', async () => {
		const plugin = createPlugin({
			name: 'component-veto',
			register(api) {
				api.components.add(PluginButton);
				api.modals.add(PluginModal);
				api.handlers.transform(() => false, { kinds: ['component', 'modal'] });
			},
		});
		const client = createBaseClient([plugin]);
		client.loadComponents = async () => {};

		await client.start();

		expect(client.components.commands).toEqual([]);
	});

	test('rejects replacements incompatible with the current handler kind', async () => {
		const plugin = createPlugin({
			name: 'incompatible-replacement',
			register(api) {
				api.commands.add(PluginPing);
				api.handlers.transform(() => new PluginButton(), { kinds: ['command', 'component'] });
			},
		});
		const client = createBaseClient([plugin]);
		client.loadCommands = async () => {
			client.commands.values = [];
		};

		await expect(client.start()).rejects.toThrow(/incompatible with handler kind "command"/);
	});

	test('allows global and guild-scoped command variants with the same name', async () => {
		const plugin = createPlugin({
			name: 'command-scope-identity',
			register(api) {
				api.commands.add(PluginPing);
				api.commands.add(DuplicatePing, { guilds: ['guild-1'] });
			},
		});
		const client = createBaseClient([plugin]);
		client.loadCommands = async () => {
			client.commands.values = [];
		};

		await client.start();

		expect(client.commands.values.filter(command => command.name === 'plugin-ping')).toHaveLength(2);
		expect(client.commands.values.map(command => command.guildId)).toContainEqual(['guild-1']);
	});

	test('uploads plugin guild-scoped commands separately from global commands', async () => {
		const plugin = createPlugin({
			name: 'guild-upload',
			register(api) {
				api.commands.add(PluginPing, { guilds: ['guild-1'] });
			},
		});
		const client = createBaseClient([plugin]);
		const uploaded: unknown[] = [];
		client.loadCommands = async () => {
			client.commands.values = [];
		};

		await client.start();
		client.rest = {
			proxy: {
				applications: (applicationId: string) => ({
					commands: {
						put: (data: unknown) => uploaded.push({ applicationId, data, scope: 'global' }),
					},
					guilds: (guildId: string) => ({
						commands: {
							put: (data: unknown) => uploaded.push({ applicationId, data, guildId, scope: 'guild' }),
						},
					}),
				}),
			},
		} as never;
		await client.uploadCommands({ applicationId: 'app' });

		expect(uploaded).toEqual([
			{ applicationId: 'app', data: { body: [] }, scope: 'global' },
			{
				applicationId: 'app',
				data: { body: [expect.objectContaining({ name: 'plugin-ping' })] },
				guildId: 'guild-1',
				scope: 'guild',
			},
		]);
	});

	test('clears stale guild commands from the upload cache', async () => {
		const client = createBaseClient();
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-upload-'));
		tempDirs.push(dir);
		const cachePath = join(dir, 'commands.json');
		await writeFile(
			cachePath,
			JSON.stringify([{ name: 'old-guild-command', description: 'old', type: 1, guild_id: ['guild-1'] }]),
		);
		const uploaded: unknown[] = [];
		client.rest = {
			proxy: {
				applications: (applicationId: string) => ({
					commands: {
						put: (data: unknown) => uploaded.push({ applicationId, data, scope: 'global' }),
					},
					guilds: (guildId: string) => ({
						commands: {
							put: (data: unknown) => uploaded.push({ applicationId, data, guildId, scope: 'guild' }),
						},
					}),
				}),
			},
		} as never;

		await client.uploadCommands({ applicationId: 'app', cachePath });

		expect(uploaded).toEqual([{ applicationId: 'app', data: { body: [] }, guildId: 'guild-1', scope: 'guild' }]);
	});

	test('uploads commands without guildId to the requested guild and leaves the global scope alone', async () => {
		const client = createBaseClient();
		const { uploaded } = captureCommandUploads(client);
		const scopedPing = new DuplicatePing();
		scopedPing.guildId = ['dev-guild'];
		const other = new GuildOnly();
		other.guildId = ['guild-1'];
		client.commands.values = [new PluginPing(), scopedPing, new GlobalEcho(), other];

		const events: unknown[] = [];
		(client as unknown as { events: unknown }).events = {
			runCustom: (_name: string, metadata: unknown) => events.push(metadata),
		};

		await client.uploadCommands({ applicationId: 'app', guildId: 'dev-guild' });

		expect(events).toEqual([
			{ applicationId: 'app', commands: 0, reason: 'redirected', scope: 'global', status: 'skipped' },
			expect.objectContaining({ commands: 2, guildId: 'dev-guild', reason: 'forced', status: 'uploaded' }),
			expect.objectContaining({ commands: 1, guildId: 'guild-1', reason: 'forced', status: 'uploaded' }),
		]);
		expect(uploaded).toEqual([
			{
				applicationId: 'app',
				data: {
					body: [
						expect.objectContaining({ name: 'plugin-ping', description: 'Duplicate ping' }),
						expect.objectContaining({ name: 'global-echo' }),
					],
				},
				guildId: 'dev-guild',
				scope: 'guild',
			},
			{
				applicationId: 'app',
				data: { body: [expect.objectContaining({ name: 'guild-only' })] },
				guildId: 'guild-1',
				scope: 'guild',
			},
		]);
	});

	test('remembers a requested guild when a later scope fails to upload', async () => {
		const client = createBaseClient();
		const { uploaded } = captureCommandUploads(client);
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-upload-'));
		tempDirs.push(dir);
		const cachePath = join(dir, 'commands.json');
		const other = new GuildOnly();
		other.guildId = ['guild-1'];
		client.commands.values = [new PluginPing(), other];
		const proxy = client.rest.proxy;
		client.rest = {
			proxy: {
				applications: (applicationId: string) => ({
					...proxy.applications(applicationId),
					guilds: (guildId: string) =>
						guildId === 'guild-1'
							? { commands: { put: () => Promise.reject(new Error('rejected')) } }
							: proxy.applications(applicationId).guilds(guildId),
				}),
			},
		} as never;

		await expect(client.uploadCommands({ applicationId: 'app', cachePath, guildId: 'dev-guild' })).rejects.toThrow(
			'rejected',
		);
		client.rest = { proxy } as never;
		uploaded.length = 0;
		await client.uploadCommands({ applicationId: 'app', cachePath });

		expect(uploaded).toContainEqual({ applicationId: 'app', data: { body: [] }, guildId: 'dev-guild', scope: 'guild' });
	});

	test('rejects an empty guild list instead of uploading globally', async () => {
		const client = createBaseClient();
		const { uploaded } = captureCommandUploads(client);
		client.commands.values = [new PluginPing()];

		for (const guildId of [[], [''], '']) {
			await expect(client.uploadCommands({ applicationId: 'app', guildId })).rejects.toMatchObject({
				code: 'BAD_OPTION',
				metadata: { received: guildId },
			});
		}
		expect(uploaded).toEqual([]);
	});

	test('tracks commands uploaded to a requested guild in the upload cache', async () => {
		const client = createBaseClient();
		const { uploaded } = captureCommandUploads(client);
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-upload-'));
		tempDirs.push(dir);
		const cachePath = join(dir, 'commands.json');
		client.commands.values = [new PluginPing()];
		const ping = { body: [expect.objectContaining({ name: 'plugin-ping' })] };
		const devGuild = { applicationId: 'app', guildId: 'dev-guild', scope: 'guild' };
		const upload = async (guildId?: string[]) => {
			uploaded.length = 0;
			await client.uploadCommands({ applicationId: 'app', cachePath, ...(guildId ? { guildId } : {}) });
			return [...uploaded];
		};
		const warn = vi.spyOn(client.logger, 'warn').mockImplementation(() => {});

		expect(await upload()).toEqual([{ applicationId: 'app', data: ping, scope: 'global' }]);
		expect(warn).not.toHaveBeenCalled();
		expect(await upload(['dev-guild'])).toEqual([{ ...devGuild, data: ping }]);
		// The command is now registered both globally and in the guild.
		expect(warn).toHaveBeenCalledTimes(1);
		expect(await upload(['dev-guild'])).toEqual([]);
		// The global scope was not written in between, so it is still up to date and only the guild is cleared.
		expect(await upload()).toEqual([{ ...devGuild, data: { body: [] } }]);

		expect(await upload(['dev-guild'])).toEqual([{ ...devGuild, data: ping }]);
		client.commands.values = [];
		expect(await upload()).toEqual([
			{ applicationId: 'app', data: { body: [] }, scope: 'global' },
			{ ...devGuild, data: { body: [] } },
		]);
	});

	test('keeps component and modal customId identity separate', async () => {
		class SharedButton extends ComponentCommand {
			componentType = 'Button' as const;
			customId = 'shared-id';
			run() {}
		}
		class SharedModal extends ModalCommand {
			customId = 'shared-id';
			run() {}
		}
		const plugin = createPlugin({
			name: 'shared-component-modal-id',
			register(api) {
				api.components.add(SharedButton);
				api.modals.add(SharedModal);
			},
		});
		const client = createBaseClient([plugin]);
		client.loadComponents = async () => {};

		await client.start();

		expect(client.components.commands.filter(component => component.customId === 'shared-id')).toHaveLength(2);
	});

	test('rejects wrong component and modal classes registered through plugin APIs', async () => {
		const componentPlugin = createPlugin({
			name: 'wrong-component',
			register(api) {
				api.components.add(PluginModal as never);
			},
		});
		const modalPlugin = createPlugin({
			name: 'wrong-modal',
			register(api) {
				api.modals.add(PluginButton as never);
			},
		});

		await expect(createBaseClient([componentPlugin]).start()).rejects.toThrow(/ComponentCommand/);
		await expect(createBaseClient([modalPlugin]).start()).rejects.toThrow(/ModalCommand/);
	});

	test('omits vetoed file-loaded events without affecting later events', async () => {
		const transformed: string[] = [];
		const laterTransformer: string[] = [];
		const vetoedEvent = { data: { name: 'messageCreate' }, run() {} };
		const keptEvent = { data: { name: 'messageUpdate' }, run() {} };
		const plugin = createPlugin({
			name: 'event-veto',
			register(api) {
				api.handlers.transform(
					event => {
						const name = 'data' in event ? (event as typeof vetoedEvent).data.name : 'unknown';
						transformed.push(name);
						if (name === 'messageCreate') return false;
						return undefined;
					},
					{ kinds: ['event'] },
				);
				api.handlers.transform(
					event => {
						if ('data' in event) laterTransformer.push((event as typeof keptEvent).data.name);
					},
					{ kinds: ['event'] },
				);
			},
		});
		const client = createGatewayClient([plugin]);
		vi.spyOn(client.events as unknown as { getFiles: () => Promise<string[]> }, 'getFiles').mockResolvedValue([
			'/events/events.js',
		]);
		vi.spyOn(
			client.events as unknown as {
				loadFilesK: () => Promise<{ name: string; path: string; file: { default: unknown[] } }[]>;
			},
			'loadFilesK',
		).mockResolvedValue([
			{
				name: 'events.js',
				path: '/events/events.js',
				file: { default: [vetoedEvent, keptEvent] },
			},
		]);

		await client.events.load('/events');

		expect(transformed).toEqual(['messageCreate', 'messageUpdate']);
		expect(laterTransformer).toEqual(['messageUpdate']);
		expect(client.events.values.MESSAGE_CREATE).toBeUndefined();
		expect(client.events.values.MESSAGE_UPDATE?.run).toBe(keptEvent.run);
	});

	test('removes every vetoed command, component, and modal during bulk reload', async () => {
		class ReloadCommand extends Command {
			name = 'veto-reload-command';
			description = 'Veto reload command';
			run() {}
		}
		class SecondReloadCommand extends Command {
			name = 'second-veto-reload-command';
			description = 'Second veto reload command';
			run() {}
		}
		class ReloadButton extends ComponentCommand {
			componentType = 'Button' as const;
			customId = 'veto-reload-button';
			run() {}
		}
		class ReloadModal extends ModalCommand {
			customId = 'veto-reload-modal';
			run() {}
		}
		const transformed: string[] = [];
		const plugin = createPlugin({
			name: 'reload-veto',
			register(api) {
				api.handlers.transform(
					(_instance, metadata) => {
						transformed.push(metadata.kind);
						return false;
					},
					{ kinds: ['command', 'component', 'modal'] },
				);
			},
		});
		const client = createBaseClient([plugin]);
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-veto-reload-'));
		tempDirs.push(dir);
		const commandPath = join(dir, 'command.cjs');
		const secondCommandPath = join(dir, 'second-command.cjs');
		const buttonPath = join(dir, 'button.cjs');
		const modalPath = join(dir, 'modal.cjs');
		(globalThis as { __SeyfertReloadCommandBase?: typeof Command }).__SeyfertReloadCommandBase = Command;
		(globalThis as { __SeyfertReloadComponentBase?: typeof ComponentCommand }).__SeyfertReloadComponentBase =
			ComponentCommand;
		(globalThis as { __SeyfertReloadModalBase?: typeof ModalCommand }).__SeyfertReloadModalBase = ModalCommand;
		await writeFile(
			commandPath,
			"const Command = globalThis.__SeyfertReloadCommandBase; module.exports = class extends Command { name = 'veto-reload-command'; description = 'Veto reload command'; run() {} };\n",
		);
		await writeFile(
			secondCommandPath,
			"const Command = globalThis.__SeyfertReloadCommandBase; module.exports = class extends Command { name = 'second-veto-reload-command'; description = 'Second veto reload command'; run() {} };\n",
		);
		await writeFile(
			buttonPath,
			"const ComponentCommand = globalThis.__SeyfertReloadComponentBase; module.exports = class extends ComponentCommand { componentType = 'Button'; customId = 'veto-reload-button'; run() {} };\n",
		);
		await writeFile(
			modalPath,
			"const ModalCommand = globalThis.__SeyfertReloadModalBase; module.exports = class extends ModalCommand { customId = 'veto-reload-modal'; run() {} };\n",
		);
		const command = new ReloadCommand();
		command.__filePath = commandPath;
		const secondCommand = new SecondReloadCommand();
		secondCommand.__filePath = secondCommandPath;
		const button = new ReloadButton();
		button.__filePath = buttonPath;
		const modal = new ReloadModal();
		modal.__filePath = modalPath;
		client.commands.values = [command, secondCommand];
		client.components.commands.splice(0, client.components.commands.length, button, modal);
		await expect(client.commands.reloadAll()).resolves.toBeUndefined();
		await expect(client.components.reloadAll()).resolves.toBeUndefined();

		expect(transformed.sort()).toEqual(['command', 'command', 'component', 'modal']);
		expect(client.commands.values).toEqual([]);
		expect(client.components.commands).toEqual([]);
	});

	test('reloads each event export independently when transforms veto or replace siblings', async () => {
		const transformed: string[] = [];
		const plugin = createPlugin({
			name: 'event-reload-veto',
			register(api) {
				api.handlers.transform(
					event => {
						transformed.push(typeof event);
						if (typeof event === 'function') {
							return { data: { name: 'messageUpdate', once: false }, run() {} };
						}
						return (event as { data?: { name?: string } }).data?.name === 'messageCreate' ? false : undefined;
					},
					{ kinds: ['event'] },
				);
			},
		});
		const client = createGatewayClient([plugin]);
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-event-reload-'));
		tempDirs.push(dir);
		const eventPath = join(dir, 'event.cjs');
		await writeFile(
			eventPath,
			"module.exports = [{ data: { name: 'messageCreate', once: false }, run() {} }, class InjectableEvent { run() {} }];\n",
		);
		client.events.values.MESSAGE_CREATE = {
			data: { name: 'messageCreate', once: false },
			run() {},
			__filePath: eventPath,
		};
		client.events.values.MESSAGE_UPDATE = {
			data: { name: 'messageUpdate', once: false },
			run() {},
			__filePath: eventPath,
		};

		await expect(client.events.reloadAll()).resolves.toBeUndefined();

		expect(transformed.sort()).toEqual(['function', 'object']);
		expect(client.events.values.MESSAGE_CREATE).toBeUndefined();
		expect(client.events.values.MESSAGE_UPDATE?.data.name).toBe('messageUpdate');
	});

	test('keeps an event export slot across successive transformed names', async () => {
		let nextName: 'guildCreate' | 'guildUpdate' = 'guildCreate';
		const plugin = createPlugin({
			name: 'event-reload-slot',
			register(api) {
				api.handlers.transform(
					() => {
						const name = nextName;
						nextName = 'guildUpdate';
						return { data: { name, once: false }, run() {} };
					},
					{ kinds: ['event'] },
				);
			},
		});
		const client = createGatewayClient([plugin]);
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-event-slot-'));
		tempDirs.push(dir);
		const eventPath = join(dir, 'event.cjs');
		await writeFile(eventPath, "module.exports = { data: { name: 'messageCreate', once: false }, run() {} };\n");
		client.events.values.MESSAGE_CREATE = {
			data: { name: 'messageCreate', once: false },
			run() {},
			__filePath: eventPath,
		};

		await expect(client.events.reload('MESSAGE_CREATE')).resolves.toMatchObject({ data: { name: 'guildCreate' } });
		await expect(client.events.reload('GUILD_CREATE')).resolves.toMatchObject({ data: { name: 'guildUpdate' } });

		expect(client.events.values.MESSAGE_CREATE).toBeUndefined();
		expect(client.events.values.GUILD_CREATE).toBeUndefined();
		expect(client.events.values.GUILD_UPDATE?.data.name).toBe('guildUpdate');
	});

	test('keeps plugin lang overlays after lang reload', async () => {
		const plugin = createPlugin({
			name: 'lang-overlay',
			register(api) {
				api.langs.contribute('en', { message: 'overlay' }, { prefix: 'plugin' });
			},
		});
		const client = createBaseClient([plugin]);
		const dir = await mkdtemp(join(tmpdir(), 'seyfert-plugin-langs-'));
		tempDirs.push(dir);
		const langPath = join(dir, 'en.cjs');
		await writeFile(langPath, "module.exports = { default: { root: 'reloaded' } };\n");
		vi.spyOn(client.langs as unknown as { getFiles: () => Promise<string[]> }, 'getFiles').mockResolvedValue([
			langPath,
		]);
		vi.spyOn(
			client.langs as unknown as {
				loadFilesK: () => Promise<{ name: string; path: string; file: { default: Record<string, string> } }[]>;
			},
			'loadFilesK',
		).mockResolvedValue([
			{
				name: 'en.cjs',
				path: langPath,
				file: { default: { root: 'base' } },
			},
		]);

		await client.loadLangs(dir);
		expect(client.langs.values.en).toEqual({ root: 'base', plugin: { message: 'overlay' } });

		await client.langs.reload('en');

		expect(client.langs.values.en).toEqual({ root: 'reloaded', plugin: { message: 'overlay' } });
	});

	test('throws attributed command conflicts', async () => {
		const first = createPlugin({
			name: 'first',
			register(api) {
				api.commands.add(PluginPing);
			},
		});
		const second = createPlugin({
			name: 'second',
			register(api) {
				api.commands.add(DuplicatePing);
			},
		});
		const client = createBaseClient([first, second]);

		await expect(client.start()).rejects.toThrow(/second.*commands|commands.*second/);
	});

	test('retries once custom events after their run fails', async () => {
		const failures: unknown[] = [];
		let attempts = 0;
		const client = createGatewayClient();
		client.events.onFail = async (_name, error) => failures.push(error);
		client.events.set([
			{
				data: { name: 'commandsLoaded', once: true },
				run() {
					attempts++;
					if (attempts === 1) throw new Error('custom boom');
				},
			},
		]);

		await client.events.runCustom('commandsLoaded', {
			kind: 'commands',
			total: 0,
			items: [],
			plugin: { total: 0, sources: {} },
		});
		await client.events.runCustom('commandsLoaded', {
			kind: 'commands',
			total: 0,
			items: [],
			plugin: { total: 0, sources: {} },
		});

		expect(attempts).toBe(2);
		expect(failures).toHaveLength(1);
	});

	test('reserves once custom events while their run is unresolved', async () => {
		const failures: unknown[] = [];
		let attempts = 0;
		let release!: () => void;
		const holdRun = new Promise<void>(resolve => {
			release = resolve;
		});
		const client = createGatewayClient();
		client.events.onFail = async (_name, error) => failures.push(error);
		client.events.set([
			{
				data: { name: 'commandsLoaded', once: true },
				run() {
					attempts++;
					return holdRun;
				},
			},
		]);

		const firstDispatch = client.events.runCustom('commandsLoaded', {
			kind: 'commands',
			total: 0,
			items: [],
			plugin: { total: 0, sources: {} },
		});
		const secondDispatch = client.events.runCustom('commandsLoaded', {
			kind: 'commands',
			total: 0,
			items: [],
			plugin: { total: 0, sources: {} },
		});

		await flushMicrotasks();
		expect(attempts).toBe(1);

		release();
		await Promise.all([firstDispatch, secondDispatch]);

		expect(attempts).toBe(1);
		expect(failures).toHaveLength(0);
	});

	test('retries once gateway events after their run fails', async () => {
		const failures: unknown[] = [];
		let attempts = 0;
		const client = createGatewayClient();
		client.events.onFail = async (_name, error) => failures.push(error);
		client.events.set([
			{
				data: { name: 'botReady', once: true },
				run() {
					attempts++;
					if (attempts === 1) throw new Error('gateway boom');
				},
			},
		]);

		await client.events.runEvent('BOT_READY' as never, client, {} as never, -1, false);
		await client.events.runEvent('BOT_READY' as never, client, {} as never, -1, false);

		expect(attempts).toBe(2);
		expect(failures).toHaveLength(1);
	});

	test('reserves once gateway events while their run is unresolved', async () => {
		const failures: unknown[] = [];
		let attempts = 0;
		let release!: () => void;
		const holdRun = new Promise<void>(resolve => {
			release = resolve;
		});
		const client = createGatewayClient();
		client.events.onFail = async (_name, error) => failures.push(error);
		client.events.set([
			{
				data: { name: 'botReady', once: true },
				run() {
					attempts++;
					return holdRun;
				},
			},
		]);

		const firstDispatch = client.events.runEvent('BOT_READY' as never, client, {} as never, -1, false);
		const secondDispatch = client.events.runEvent('BOT_READY' as never, client, {} as never, -1, false);

		await flushMicrotasks();
		expect(attempts).toBe(1);

		release();
		await Promise.all([firstDispatch, secondDispatch]);

		expect(attempts).toBe(1);
		expect(failures).toHaveLength(0);
	});

	test('orders exact and any plugin event listeners together', async () => {
		const calls: string[] = [];
		const any = createPlugin({
			name: 'any-listener',
			register(api) {
				api.events.onAny(name => calls.push(`any:${name}`), { order: PluginOrder.After });
			},
		});
		const exact = createPlugin({
			name: 'exact-listener',
			register(api) {
				api.events.on('commandsLoaded', () => calls.push('exact'), { order: PluginOrder.Before });
			},
		});
		const client = createBaseClient([any, exact]);

		await client.events.runCustom('commandsLoaded', {
			kind: 'commands',
			total: 0,
			items: [],
			plugin: { total: 0, sources: Object.create(null) },
		});

		expect(calls).toEqual(['exact', 'any:commandsLoaded']);
	});

	test('warns and continues when an assigned middleware is not registered', async () => {
		const warn = vi.fn();
		const context = {
			client: {
				middlewares: {},
				logger: { warn },
			},
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		const result = await BaseCommand.__runMiddlewares(context, ['auth' as never], false);

		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('Command "secure"');
		expect(warn.mock.calls[0][0]).toContain('"auth"');
		expect(result).toEqual({});
	});

	test('returns middleware denial metadata for stopped global and command middleware', async () => {
		const stopGlobal = createMiddleware<void>(({ stop }) => stop('global denied'));
		const stopCommand = createMiddleware<void>(({ stop }) => stop('command denied'));
		const context = {
			client: Object.assign(createBaseClient(), {
				middlewares: {
					stopCommand,
					stopGlobal,
				},
				logger: { warn: vi.fn() },
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		await expect(BaseCommand.__runMiddlewares(context, ['stopGlobal' as never], true)).resolves.toEqual({
			error: 'global denied',
			metadata: { middleware: 'stopGlobal', scope: 'global', stage: 'afterOptions' },
		});
		await expect(BaseCommand.__runMiddlewares(context, ['stopCommand' as never], false)).resolves.toEqual({
			error: 'command denied',
			metadata: { middleware: 'stopCommand', scope: 'command', stage: 'afterOptions' },
		});
	});

	test('treats stop() / stop(null) / stop(undefined) as pass', async () => {
		const passNoArg = createMiddleware<void>(({ stop }) => stop());
		const passNull = createMiddleware<void>(({ stop }) => stop(null));
		const passUndefined = createMiddleware<void>(({ stop }) => stop(undefined));
		const context = {
			client: Object.assign(createBaseClient(), {
				middlewares: { passNoArg, passNull, passUndefined },
				logger: { warn: vi.fn() },
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		await expect(BaseCommand.__runMiddlewares(context, ['passNoArg' as never], false)).resolves.toEqual({
			pass: true,
		});
		await expect(BaseCommand.__runMiddlewares(context, ['passNull' as never], false)).resolves.toEqual({
			pass: true,
		});
		await expect(BaseCommand.__runMiddlewares(context, ['passUndefined' as never], false)).resolves.toEqual({
			pass: true,
		});
	});

	test('rejects the runner promise when an async middleware rejects', async () => {
		const error = new Error('async denied');
		const asyncReject = createMiddleware<void>(() => Promise.reject(error));
		const wrapper = createPlugin({
			name: 'rejection-wrapper',
			register(api) {
				api.middlewares.wrap(async (invocation, run) => {
					await run(invocation);
				});
			},
		});
		const logger = { error: vi.fn(), warn: vi.fn() };
		const context = {
			client: Object.assign(createBaseClient([wrapper]), {
				middlewares: {
					asyncReject,
				},
				logger,
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		// An exception (async rejection) is an internal error, not a denial: it rejects the
		// runner so it lands on onInternalError, identical to a synchronous throw.
		await expect(BaseCommand.__runMiddlewares(context, ['asyncReject' as never], false)).rejects.toBe(error);
		expect(logger.error).not.toHaveBeenCalled();
	});

	test('keeps synchronous middleware throws as rejected runner promises', async () => {
		const syncThrow = createMiddleware<void>(() => {
			throw new Error('sync failed');
		});
		const logger = { error: vi.fn(), warn: vi.fn() };
		const context = {
			client: Object.assign(createBaseClient(), {
				middlewares: {
					syncThrow,
				},
				logger,
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		await expect(BaseCommand.__runMiddlewares(context, ['syncThrow' as never], false)).rejects.toThrow('sync failed');
		expect(logger.error).not.toHaveBeenCalled();
	});

	test('keeps synchronous throws from middleware invoked after async next as rejected runner promises', async () => {
		const asyncNext = createMiddleware<void>(async ({ next }) => {
			await Promise.resolve();
			next();
		});
		const syncThrow = createMiddleware<void>(() => {
			throw new Error('sync failed after async next');
		});
		const logger = { error: vi.fn(), warn: vi.fn() };
		const context = {
			client: Object.assign(createBaseClient(), {
				middlewares: {
					asyncNext,
					syncThrow,
				},
				logger,
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		await expect(
			BaseCommand.__runMiddlewares(context, ['asyncNext' as never, 'syncThrow' as never], false),
		).rejects.toThrow('sync failed after async next');
		expect(logger.error).not.toHaveBeenCalled();
	});

	test('keeps synchronous throws from callback-scheduled next as rejected runner promises', async () => {
		const callbackNext = createMiddleware<void>(({ next }) => {
			setTimeout(next, 0);
		});
		const syncThrow = createMiddleware<void>(() => {
			throw new Error('sync failed after callback next');
		});
		const logger = { error: vi.fn(), warn: vi.fn() };
		const context = {
			client: Object.assign(createBaseClient(), {
				middlewares: {
					callbackNext,
					syncThrow,
				},
				logger,
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		await expect(
			BaseCommand.__runMiddlewares(context, ['callbackNext' as never, 'syncThrow' as never], false),
		).rejects.toThrow('sync failed after callback next');
		expect(logger.error).not.toHaveBeenCalled();
	});

	test('rejects with the async error even after next has advanced', async () => {
		const error = new Error('auth failed late');
		let rejectAuth!: (error: Error) => void;
		const auth = createMiddleware<void>(({ next }) => {
			next();
			return new Promise((_resolve, reject) => {
				rejectAuth = reject;
			});
		});
		const audit = createMiddleware<void>(() => undefined);
		const logger = { error: vi.fn(), warn: vi.fn() };
		const context = {
			client: Object.assign(createBaseClient(), {
				middlewares: {
					auth,
					audit,
				},
				logger,
			}),
			command: { name: 'secure' },
			globalMetadata: {},
			metadata: {},
		} as never;

		const result = BaseCommand.__runMiddlewares(context, ['auth' as never, 'audit' as never], false);
		rejectAuth(error);

		// Even though `auth` already called next(), its later rejection still rejects the runner
		// (the chain had not resolved) and surfaces the original error to onInternalError.
		await expect(result).rejects.toBe(error);
		expect(logger.error).not.toHaveBeenCalled();
	});

	test('wraps bot and plugin middleware calls in order across contribution reloads', async () => {
		const calls: string[] = [];
		const audit = createMiddleware<void>(({ context, stop }) => {
			calls.push('audit');
			expect(context.metadata).toEqual({ auth: { verified: true } });
			stop('denied');
		});
		const auth = createMiddleware<{ verified: boolean }>(async ({ next }) => {
			await Promise.resolve();
			next({ verified: true });
		});
		const contributor = createPlugin({ name: 'audit', middlewares: { audit } });
		const wrapper = createPlugin({
			name: 'wrapper',
			register(api) {
				api.middlewares.wrap((invocation, run) => {
					calls.push(`inner:${invocation.name}`);
					return run(invocation);
				});
			},
			setup(_client, api) {
				api?.middlewares.wrap(
					(invocation, run) => {
						calls.push(`${invocation.scope}:${invocation.name}`);
						return run(invocation);
					},
					{ order: PluginOrder.Before },
				);
			},
		});
		const client = createBaseClient([contributor, wrapper]);
		client.setServices({ middlewares: { auth } as never });
		await client.start();
		try {
			await client.reloadPluginContributions();
			const context = { client, metadata: {}, globalMetadata: {} } as never;
			await expect(BaseCommand.__runMiddlewares(context, ['auth', 'audit'] as never, false)).resolves.toEqual({
				error: 'denied',
				metadata: { middleware: 'audit', scope: 'command', stage: 'afterOptions' },
			});
			expect(calls).toEqual(['command:auth', 'inner:auth', 'command:audit', 'inner:audit', 'audit']);
			expect(client.middlewares).toMatchObject({ auth, audit });
		} finally {
			await client.close();
		}
		calls.length = 0;
		await expect(
			BaseCommand.__runMiddlewares(
				{ client, metadata: {}, globalMetadata: {} } as never,
				['auth', 'audit'] as never,
				false,
			),
		).resolves.toMatchObject({ error: 'denied' });
		expect(calls).toEqual(['audit']);
	});

	test('plugin middleware stages override the declared stage without restaging the shared handler', async () => {
		const calls: string[] = [];
		const shared = createMiddleware<void>(({ next }) => next(), { stage: 'beforePermissions' });
		const plugin = createPlugin({
			name: 'staged',
			register(api) {
				api.middlewares.add('declared', shared);
				api.middlewares.add('restaged', shared, { stage: 'beforeOptions' });
				api.middlewares.wrap((invocation, run) => {
					calls.push(`${invocation.stage}:${invocation.name}`);
					return run(invocation);
				});
			},
		});
		const client = createBaseClient([plugin]);
		await client.start();
		try {
			const context = { client, metadata: {}, globalMetadata: {} } as never;
			await expect(BaseCommand.__runMiddlewares(context, ['restaged', 'declared'] as never, false)).resolves.toEqual(
				{},
			);
			expect(calls).toEqual(['beforePermissions:declared', 'beforeOptions:restaged']);
			expect(client.middlewares?.declared).toBe(shared);
		} finally {
			await client.close();
		}
	});

	test('runs command observers with middleware denial metadata and isolates observer failures', async () => {
		const calls: unknown[] = [];
		const logger = { error: vi.fn() };
		const good = createPlugin({
			name: 'good-observer',
			register(api) {
				api.commands.observe({
					onMiddlewaresError(_context, error, metadata) {
						calls.push({ error, metadata });
					},
				});
			},
		});
		const bad = createPlugin({
			name: 'bad-observer',
			register(api) {
				api.commands.observe({
					onMiddlewaresError() {
						throw new Error('observer failed');
					},
				});
			},
		});
		const client = createBaseClient([bad, good]);
		client.logger = logger as never;

		await runPluginCommandObservers(client, 'onMiddlewaresError', {} as never, 'denied', {
			middleware: 'auth',
			scope: 'global',
			stage: 'beforePermissions',
		});

		expect(calls).toEqual([
			{ error: 'denied', metadata: { middleware: 'auth', scope: 'global', stage: 'beforePermissions' } },
		]);
		expect(logger.error).toHaveBeenCalledOnce();
	});

	test('checks plugin requirements and records optional dependency warnings', () => {
		const storage = createPlugin({ name: 'storage' });
		const economy = createPlugin({
			name: 'economy',
			imports: [storage],
			requires: ['plugin:storage', { req: 'plugin:redis', optional: true }],
			register(api) {
				expect(api.has('plugin:storage')).toBe(true);
				expect(api.has('plugin:redis')).toBe(false);
			},
		});
		const client = createBaseClient([economy]);

		expect(client.plugins.diagnostics).toEqual([
			expect.objectContaining({ name: 'storage', requirements: [] }),
			expect.objectContaining({
				name: 'economy',
				requirements: [
					expect.objectContaining({ req: 'plugin:storage', optional: false, satisfied: true }),
					expect.objectContaining({ req: 'plugin:redis', optional: true, satisfied: false }),
				],
				messages: [
					expect.objectContaining({
						code: 'missing-optional-requirement',
						phase: 'requires',
					}),
				],
			}),
		]);
	});

	test('throws attributed errors for missing required plugin dependencies', () => {
		const plugin = createPlugin({
			name: 'needs-storage',
			requires: ['plugin:storage'],
		});

		expect(() => createBaseClient([plugin])).toThrow(/needs-storage.*requires|requires.*needs-storage/);
	});

	test('does not authorize overrides through optional unsatisfied requirements', async () => {
		const owner = createPlugin({
			name: 'owner',
			version: '1.0.0',
			register(api) {
				api.commands.add(PluginPing);
			},
		});
		const mutator = createPlugin({
			name: 'mutator',
			imports: [owner],
			requires: [{ req: 'plugin:owner', range: '>=2.0.0', optional: true }],
			register(api) {
				api.commands.add(DuplicatePing, { override: true });
			},
		});
		const client = createBaseClient([mutator]);

		await expect(client.start()).rejects.toThrow(/requires plugin "owner"/);
	});

	test('lets plugins contribute gateway intents from gateway and cache APIs', async () => {
		const plugin = createPlugin({
			name: 'intent-plugin',
			register(api) {
				api.gateway.addIntents('Guilds');
				api.cache.resource('intentCache', PluginCacheResource, { intents: [GatewayIntentBits.GuildMembers] });
			},
		});
		const client = createGatewayClient([plugin]);

		await client.start({ connection: { intents: ['GuildMessages'] } }, false);

		expect(client.cache.intents & GatewayIntentBits.GuildMessages).toBe(GatewayIntentBits.GuildMessages);
		expect(client.cache.intents & GatewayIntentBits.Guilds).toBe(GatewayIntentBits.Guilds);
		expect(client.cache.intents & GatewayIntentBits.GuildMembers).toBe(GatewayIntentBits.GuildMembers);
	});

	test('wraps autocomplete execution through plugin hooks', async () => {
		const calls: string[] = [];
		const plugin = createPlugin({
			name: 'autocomplete-wrapper',
			register(api) {
				api.autocomplete.wrap(async ({ command }, next) => {
					calls.push('before');
					await next();
					calls.push(command?.name ?? 'missing');
					calls.push('after');
				});
			},
		});
		const client = createBaseClient([plugin]);
		await client.start();

		await client.handleCommand.autocomplete(
			{} as never,
			{
				fullCommandName: 'search',
				getCommand: () => ({ name: 'search' }),
			} as never,
			{
				name: 'query',
				autocomplete: async () => calls.push('run'),
			} as never,
		);

		expect(calls).toEqual(['before', 'run', 'query', 'after']);
	});

	test('wraps gateway send payloads through plugin hooks', async () => {
		const sent: GatewaySendPayload[] = [];
		const plugin = createPlugin({
			name: 'gateway-wrapper',
			register(api) {
				api.gateway.wrapSendPayload(({ payload }) => ({
					...payload,
					d: 'wrapped' as never,
				}));
			},
		});
		const client = createGatewayClient([plugin]);
		client.setServices({
			gateway: new ShardManager({
				token: 'token',
				intents: 0,
				info: gatewayInfo(),
				handlePayload() {},
			}),
		});
		client.gateway.set(0, {
			send: async (_force: boolean, payload: GatewaySendPayload) => {
				sent.push(payload);
			},
		} as never);

		await client.gateway.send(0, { op: GatewayOpcodes.Heartbeat, d: null });

		expect(sent).toEqual([{ op: GatewayOpcodes.Heartbeat, d: 'wrapped' }]);
	});

	test('resolves the current worker shard after asynchronous gateway wrappers finish', async () => {
		let releaseWrapper!: () => void;
		const wrapperBlocked = new Promise<void>(resolve => {
			releaseWrapper = resolve;
		});
		const plugin = createPlugin({
			name: 'worker-gateway-async-wrapper',
			register(api) {
				api.gateway.wrapSendPayload(async ({ payload }) => {
					await wrapperBlocked;
					return payload;
				});
			},
		});
		const client = new WorkerClient({ getRC: runtimeConfig, plugins: [plugin], postMessage: () => {} });
		setWorkerData(client);
		const oldSend = vi.fn(async () => {});
		const currentSend = vi.fn(async () => {});
		client.shards.set(0, { send: oldSend } as never);

		const sending = client.sendGatewayPayload(0, { op: GatewayOpcodes.Heartbeat, d: null });
		await flushMicrotasks();
		client.shards.set(0, { send: currentSend } as never);
		releaseWrapper();

		await expect(sending).resolves.toBe(true);
		expect(oldSend).not.toHaveBeenCalled();
		expect(currentSend).toHaveBeenCalledExactlyOnceWith(false, {
			op: GatewayOpcodes.Heartbeat,
			d: null,
		});
	});

	test('wraps manager-requested worker sends before forcing the current shard', async () => {
		const messages: unknown[] = [];
		const plugin = createPlugin({
			name: 'worker-manager-gateway-wrapper',
			register(api) {
				api.gateway.wrapSendPayload(({ payload }) => ({ ...payload, d: 'wrapped' as never }));
			},
		});
		const client = new WorkerClient({
			getRC: runtimeConfig,
			plugins: [plugin],
			postMessage: message => messages.push(message),
		});
		setWorkerData(client, 9);
		const sent = vi.fn(async () => {});
		client.shards.set(0, { send: sent } as never);

		await client.handleManagerMessages({
			type: 'SEND_PAYLOAD',
			shardId: 0,
			nonce: 'request-one',
			op: GatewayOpcodes.Heartbeat,
			d: null,
		});

		expect(sent).toHaveBeenCalledExactlyOnceWith(true, {
			op: GatewayOpcodes.Heartbeat,
			d: 'wrapped',
		});
		expect(messages).toEqual([{ type: 'RESULT_PAYLOAD', nonce: 'request-one', workerId: 9 }]);
	});

	test('reports vetoed and unavailable worker gateway sends', async () => {
		const sent = vi.fn();
		const plugin = createPlugin({
			name: 'worker-gateway-veto',
			register(api) {
				api.gateway.wrapSendPayload(() => null);
			},
		});
		const client = new WorkerClient({ getRC: runtimeConfig, plugins: [plugin], postMessage: () => {} });
		setWorkerData(client);
		client.shards.set(0, { send: sent } as never);

		await expect(client.sendGatewayPayload(0, { op: GatewayOpcodes.Heartbeat, d: null })).resolves.toBe(false);
		expect(sent).not.toHaveBeenCalled();

		const availableWrapper = vi.fn(({ payload }: { payload: GatewaySendPayload }) => payload);
		const missingClient = new WorkerClient({
			getRC: runtimeConfig,
			plugins: [
				createPlugin({
					name: 'worker-gateway-missing-shard',
					register(api) {
						api.gateway.wrapSendPayload(availableWrapper);
					},
				}),
			],
			postMessage: () => {},
		});
		setWorkerData(missingClient);
		await expect(missingClient.sendGatewayPayload(1, { op: GatewayOpcodes.Heartbeat, d: null })).rejects.toMatchObject({
			code: 'INTERNAL_ERROR',
			metadata: expect.objectContaining({ detail: `Shard #1 doesn't exist` }),
		});
		expect(availableWrapper).toHaveBeenCalledOnce();
	});

	test('runs gateway dispatch interceptors before cache and events', async () => {
		const calls: string[] = [];
		const packets: GatewayDispatchPayload[] = [];
		const events: unknown[] = [];
		const plugin = createPlugin({
			name: 'gateway-dispatch',
			register(api) {
				api.cache.resource('pluginDispatchResource', PluginCacheResource, {
					onPacket(event) {
						packets.push(event);
					},
				});
				api.events.onAny((name, data, _client, shardId) => {
					if (name === 'PLUGIN_TEST_EVENT') events.push({ data, shardId });
				});
				api.gateway.onDispatch(
					(packet, next, meta) => {
						const data = packet.d as unknown as { value: string };
						calls.push(`before:${data.value}:${meta.shardId}`);
						return next({ ...packet, d: { value: 'middle' } as never });
					},
					{ order: PluginOrder.Before },
				);
				api.gateway.onDispatch(
					packet => {
						const data = packet.d as unknown as { value: string };
						calls.push(`after:${data.value}`);
						return { ...packet, d: { value: `${data.value}:after` } as never };
					},
					{ order: PluginOrder.After },
				);
			},
		});
		const client = createGatewayClient([plugin]);

		await runGatewayPacket(
			client,
			{ op: GatewayOpcodes.Dispatch, t: 'PLUGIN_TEST_EVENT', s: 1, d: { value: 'start' } } as never,
			7,
		);

		expect(calls).toEqual(['before:start:7', 'after:middle']);
		expect(packets).toEqual([
			expect.objectContaining({
				t: 'PLUGIN_TEST_EVENT',
				d: { value: 'middle:after' },
			}),
		]);
		expect(events).toEqual([{ data: { value: 'middle:after' }, shardId: 7 }]);
		expect(client.plugins.diagnostics[0]?.gatewayDispatchInterceptors).toBe(2);
	});

	test('lets gateway dispatch interceptors veto inbound packets', async () => {
		const packets: GatewayDispatchPayload[] = [];
		const events: string[] = [];
		const plugin = createPlugin({
			name: 'gateway-veto',
			register(api) {
				api.cache.resource('pluginDispatchVetoResource', PluginCacheResource, {
					onPacket(event) {
						packets.push(event);
					},
				});
				api.events.onAny(name => {
					events.push(name);
				});
				api.gateway.onDispatch(() => null);
			},
		});
		const client = createGatewayClient([plugin]);

		await runGatewayPacket(
			client,
			{ op: GatewayOpcodes.Dispatch, t: 'PLUGIN_TEST_EVENT', s: 1, d: { value: 'start' } } as never,
			7,
		);

		expect(packets).toEqual([]);
		expect(events).toEqual([]);
		expect(client.plugins.diagnostics[0]?.messages).toContainEqual(
			expect.objectContaining({
				phase: 'gateway.onDispatch',
				code: 'gateway-dispatch-veto',
				data: { shardId: 7, op: GatewayOpcodes.Dispatch, event: 'PLUGIN_TEST_EVENT' },
			}),
		);
	});

	test.each(['pass', 'replace', 'veto', 'throw'] as const)(
		'keeps guild write order across an async dispatch interceptor that does %s',
		async mode => {
			const plugin = createPlugin({
				name: 'slow-member-removal',
				register(api) {
					api.gateway.onDispatch(async (packet, next) => {
						if (packet.t !== 'GUILD_MEMBER_REMOVE') return next(packet);
						await new Promise(resolve => setTimeout(resolve, 5));
						if (mode === 'veto') return null;
						if (mode === 'throw') throw new Error('interceptor failed');
						return next(mode === 'replace' ? { ...packet, d: { ...packet.d } } : packet);
					});
				},
			});
			const client = createGatewayClient([plugin]);
			client.setServices({ cache: { trackMemberCount: true } });
			const guild = (count: number) =>
				({
					op: GatewayOpcodes.Dispatch,
					t: 'GUILD_CREATE',
					s: 1,
					d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: count },
				}) as never;
			await runGatewayPacket(client, guild(10));

			const removal = runGatewayPacket(client, {
				op: GatewayOpcodes.Dispatch,
				t: 'GUILD_MEMBER_REMOVE',
				s: 2,
				d: { user: { id: 'user-1', username: 'user' }, guild_id: 'guild-1' },
			} as never);
			// This snapshot comes after the removal, so it already leaves the member out.
			const snapshot = runGatewayPacket(client, guild(9));

			if (mode === 'throw') await expect(removal).rejects.toThrow();
			else await removal;
			await snapshot;

			expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(9);
		},
	);

	test.each(
		(['client', 'worker', 'resharded worker'] as const).flatMap(kind =>
			[false, true].map(tracking => ({ kind, tracking })),
		),
	)(
		'keeps payload hooks and guild order through forwarding overrides in $kind ingress (tracking: $tracking)',
		async ({ kind, tracking }) => {
			let payloadCalls = 0;
			const options = {
				getRC: runtimeConfig,
				postMessage: () => {},
				async handlePayload(_shardId: number, packet: GatewayDispatchPayload) {
					payloadCalls++;
					if (packet.t !== 'GUILD_MEMBER_REMOVE') return;
					await new Promise(resolve => setTimeout(resolve, 5));
					packet.d = { ...packet.d };
				},
			};
			class ForwardingClient extends Client {
				protected override async onPacket(shardId: number, packet: GatewayDispatchPayload) {
					await Promise.resolve();
					return super.onPacket(shardId, packet);
				}
			}
			class ForwardingWorker extends WorkerClient {
				protected override async onPacket(packet: GatewayDispatchPayload, shardId: number) {
					await Promise.resolve();
					return super.onPacket(packet, shardId);
				}
			}
			class ForwardingEvents extends EventHandler {
				override async execute(
					raw: GatewayDispatchPayload,
					client: Client<true> | WorkerClient<true>,
					shardId: number,
				) {
					await Promise.resolve();
					return super.execute(raw, client, shardId);
				}
				override async runEvent(
					name: Parameters<EventHandler['runEvent']>[0],
					client: Client | WorkerClient,
					packet: unknown,
					shardId: number,
					runCache = true,
				) {
					await Promise.resolve();
					return super.runEvent(name, client, packet, shardId, runCache);
				}
			}
			const client = kind === 'client' ? new ForwardingClient(options) : new ForwardingWorker(options);
			client.events = new ForwardingEvents(client);
			client.setServices({ cache: { trackMemberCount: tracking } });
			let dispatch: (packet: GatewayDispatchPayload) => unknown;
			if (client instanceof WorkerClient) {
				setWorkerData(client);
				const shard = client.createShard(0, { info: gatewayInfo(), compress: false, properties: {} as never });
				if (kind === 'resharded worker') {
					client.resharding.set(0, shard);
					await client.handleManagerMessages({ type: 'CONNECT_ALL_SHARDS_RESHARDING', totalShards: 1 });
				}
				dispatch = packet => shard.options.handlePayload(0, packet);
			} else {
				const request = vi.spyOn(client.rest, 'request').mockResolvedValue(gatewayInfo());
				try {
					await client.start({}, false);
				} finally {
					request.mockRestore();
				}
				dispatch = packet => client.gateway.options.handlePayload(0, packet);
			}
			const guild = (count: number) =>
				({
					op: GatewayOpcodes.Dispatch,
					t: 'GUILD_CREATE',
					s: 1,
					d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: count },
				}) as never;
			await dispatch(guild(10));

			const removal = dispatch({
				op: GatewayOpcodes.Dispatch,
				t: 'GUILD_MEMBER_REMOVE',
				s: 2,
				d: { user: { id: 'user-1', username: 'user' }, guild_id: 'guild-1' },
			} as never);
			// This snapshot comes after the removal, so it already leaves the member out.
			await Promise.all([removal, dispatch(guild(9))]);

			expect(payloadCalls).toBe(3);
			expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(9);
		},
	);

	test.each(['veto', 'throw'] as const)(
		'a dispatch that exits through %s keeps a later snapshot behind the preceding cache write',
		async mode => {
			const plugin = createPlugin({
				name: 'early-dispatch-exit',
				register(api) {
					api.gateway.onDispatch((packet, next) => {
						if (packet.t !== 'GUILD_MEMBER_REMOVE') return next(packet);
						if (mode === 'throw') throw new Error('dispatch failed');
						return null;
					});
				},
			});
			const client = createGatewayClient([plugin]);
			client.setServices({ cache: { trackMemberCount: true } });
			const guild = (member_count: number) => ({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count } }) as never;
			await runGatewayPacket(client, guild(10));
			const entered = Promise.withResolvers<void>();
			const gate = Promise.withResolvers<void>();
			const increment = client.cache.guilds!.incrementMemberCount.bind(client.cache.guilds);
			const spy = vi.spyOn(client.cache.guilds!, 'incrementMemberCount').mockImplementation(async (from, id, delta) => {
				entered.resolve();
				await gate.promise;
				return increment(from, id, delta);
			});
			const joining = runGatewayPacket(client, {
				t: 'GUILD_MEMBER_ADD',
				d: { guild_id: 'guild-1', user: { id: 'user-1' } },
			} as never);
			let snapshot: ReturnType<typeof runGatewayPacket> | undefined;
			try {
				await entered.promise;
				const removed = runGatewayPacket(client, {
					t: 'GUILD_MEMBER_REMOVE',
					d: { guild_id: 'guild-1', user: { id: 'user-1' } },
				} as never);
				if (mode === 'throw') await expect(removed).rejects.toThrow('dispatch failed');
				else expect(await removed).toBeNull();
				snapshot = runGatewayPacket(client, guild(20));
				await flushMicrotasks(10);
				expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
			} finally {
				gate.resolve();
				await Promise.all([joining, snapshot]);
				spy.mockRestore();
			}
			expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(20);
		},
	);

	test('releases the guild cache phase before a listener dispatches another packet for that guild', async () => {
		let client: Client;
		const plugin = createPlugin({
			name: 'member-listener-cache-write',
			register(api) {
				api.events.on('guildMemberAdd', async () => {
					await runGatewayPacket(client, {
						t: 'GUILD_UPDATE',
						d: { id: 'guild-1', name: 'updated by listener' },
					} as never);
				});
			},
		});
		client = createGatewayClient([plugin]);
		client.setServices({ cache: { trackMemberCount: true } });
		await runGatewayPacket(client, {
			t: 'GUILD_CREATE',
			d: { id: 'guild-1', name: 'guild', member_count: 10 },
		} as never);
		await runGatewayPacket(client, {
			t: 'GUILD_MEMBER_ADD',
			d: { guild_id: 'guild-1', user: { id: 'user-1', username: 'user' } },
		} as never);
		expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({
			member_count: 11,
			name: 'updated by listener',
		});
	});

	test('orders a packet changed from typing into a member removal before a later snapshot', async () => {
		const entered = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<undefined>();
		const plugin = createPlugin({
			name: 'typing-to-member-removal',
			register(api) {
				api.gateway.onDispatch((packet, next) =>
					packet.t === 'TYPING_START'
						? next({ ...packet, t: 'GUILD_MEMBER_REMOVE', d: { guild_id: 'guild-1', user: { id: 'user-1' } } } as never)
						: next(packet),
				);
				api.events.on('guildMemberRemove', () => {});
			},
		});
		const client = createGatewayClient([plugin]);
		client.setServices({ cache: { trackMemberCount: true } });
		const guild = (member_count: number) => ({ t: 'GUILD_CREATE', d: { id: 'guild-1', member_count } }) as never;
		await runGatewayPacket(client, guild(10));
		const get = vi.spyOn(client.cache.members!, 'get').mockImplementation(() => {
			entered.resolve();
			return gate.promise as never;
		});
		const removal = runGatewayPacket(client, { t: 'TYPING_START', d: { guild_id: 'guild-1' } } as never);
		let snapshot: ReturnType<typeof runGatewayPacket> | undefined;
		try {
			await entered.promise;
			snapshot = runGatewayPacket(client, guild(9));
			await flushMicrotasks(10);
			expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
		} finally {
			gate.resolve(undefined);
			await Promise.all([removal, snapshot]);
			get.mockRestore();
		}
		expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(9);
	});

	test('releases a member packet changed into typing before its listener writes the same guild', async () => {
		let client: Client;
		const plugin = createPlugin({
			name: 'member-removal-to-typing',
			register(api) {
				api.gateway.onDispatch((packet, next) =>
					packet.t === 'GUILD_MEMBER_REMOVE'
						? next({
								...packet,
								t: 'TYPING_START',
								d: { guild_id: 'guild-1', channel_id: 'channel-1', user_id: 'user-1', timestamp: 0 },
							} as never)
						: next(packet),
				);
				api.events.on('typingStart', async () => {
					await runGatewayPacket(client, { t: 'GUILD_UPDATE', d: { id: 'guild-1', name: 'from listener' } } as never);
				});
			},
		});
		client = createGatewayClient([plugin]);
		client.setServices({ cache: { trackMemberCount: true } });
		await runGatewayPacket(client, { t: 'GUILD_CREATE', d: { id: 'guild-1', member_count: 10 } } as never);
		await runGatewayPacket(client, {
			t: 'GUILD_MEMBER_REMOVE',
			d: { guild_id: 'guild-1', user: { id: 'user-1' } },
		} as never);
		expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({ member_count: 10, name: 'from listener' });
	});

	test('moves the guild write place when a dispatch interceptor redirects a packet to another guild', async () => {
		const plugin = createPlugin({
			name: 'redirect-member-removal',
			register(api) {
				api.gateway.onDispatch(async (packet, next) => {
					if (packet.t !== 'GUILD_MEMBER_REMOVE') return next(packet);
					await new Promise(resolve => setTimeout(resolve, 5));
					return next({ ...packet, d: { ...packet.d, guild_id: 'guild-2' } });
				});
			},
		});
		const client = createGatewayClient([plugin]);
		client.setServices({ cache: { trackMemberCount: true } });
		const guild = (id: string, count: number) =>
			({
				op: GatewayOpcodes.Dispatch,
				t: 'GUILD_CREATE',
				s: 1,
				d: { id, name: id, joined_at: new Date().toISOString(), member_count: count },
			}) as never;
		await runGatewayPacket(client, guild('guild-1', 10));
		await runGatewayPacket(client, guild('guild-2', 20));

		await runGatewayPacket(client, {
			op: GatewayOpcodes.Dispatch,
			t: 'GUILD_MEMBER_REMOVE',
			s: 2,
			d: { user: { id: 'user-1', username: 'user' }, guild_id: 'guild-1' },
		} as never);
		await Promise.all([runGatewayPacket(client, guild('guild-1', 10)), runGatewayPacket(client, guild('guild-2', 19))]);

		expect((await client.cache.guilds?.raw('guild-1'))?.member_count).toBe(10);
		expect((await client.cache.guilds?.raw('guild-2'))?.member_count).toBe(19);
	});

	test('frees a guild packet place when handling fails before the cache sees it', async () => {
		const client = createGatewayClient();
		client.setServices({ cache: { trackMemberCount: true } });
		await runGatewayPacket(client, {
			op: GatewayOpcodes.Dispatch,
			t: 'GUILD_CREATE',
			s: 1,
			d: { id: 'guild-1', name: 'guild', joined_at: new Date().toISOString(), member_count: 10 },
		} as never);
		const execute = vi.spyOn(client.events, 'execute').mockRejectedValueOnce(new Error('component stop failed'));

		await expect(
			runGatewayPacket(client, { op: GatewayOpcodes.Dispatch, t: 'GUILD_DELETE', s: 2, d: { id: 'guild-1' } } as never),
		).rejects.toThrow('component stop failed');
		execute.mockRestore();

		await runGatewayPacket(client, {
			op: GatewayOpcodes.Dispatch,
			t: 'GUILD_UPDATE',
			s: 3,
			d: { id: 'guild-1', name: 'still writable' },
		} as never);
		expect(await client.cache.guilds?.raw('guild-1')).toMatchObject({ name: 'still writable' });
	});

	test('keeps downstream gateway dispatch veto sticky after await next', async () => {
		const packets: GatewayDispatchPayload[] = [];
		const events: string[] = [];
		const first = createPlugin({
			name: 'first-gateway-dispatch-sticky',
			register(api) {
				api.cache.resource('pluginDispatchStickyResource', PluginCacheResource, {
					onPacket(event) {
						packets.push(event);
					},
				});
				api.events.onAny(name => {
					events.push(name);
				});
				api.gateway.onDispatch(async (packet, next) => {
					await next(packet);
					return packet;
				});
			},
		});
		const veto = createPlugin({
			name: 'downstream-gateway-dispatch-sticky',
			register(api) {
				api.gateway.onDispatch(() => null);
			},
		});
		const client = createGatewayClient([first, veto]);

		await expect(
			runGatewayPacket(
				client,
				{ op: GatewayOpcodes.Dispatch, t: 'PLUGIN_TEST_EVENT', s: 1, d: { value: 'start' } } as never,
				7,
			),
		).resolves.toBeNull();

		expect(packets).toEqual([]);
		expect(events).toEqual([]);
		expect(client.plugins.diagnostics[0]?.messages).toEqual([]);
		expect(client.plugins.diagnostics[1]?.messages).toEqual([
			expect.objectContaining({
				phase: 'gateway.onDispatch',
				code: 'gateway-dispatch-veto',
			}),
		]);
	});

	test('sends transformed worker gateway dispatch packets to the parent', async () => {
		const messages: unknown[] = [];
		const plugin = createPlugin({
			name: 'worker-gateway-dispatch-transform',
			register(api) {
				api.gateway.onDispatch(packet => ({
					...packet,
					d: { value: 'worker' } as never,
				}));
			},
		});
		const client = new WorkerClient({
			getRC: runtimeConfig,
			plugins: [plugin],
			postMessage: body => messages.push(body),
			sendPayloadToParent: true,
		});
		setWorkerData(client, 9);
		const shard = client.createShard(0, { info: gatewayInfo(), compress: false });

		await shard.options.handlePayload(0, {
			op: GatewayOpcodes.Dispatch,
			t: 'PLUGIN_TEST_EVENT',
			s: 1,
			d: { value: 'start' },
		} as never);

		expect(messages).toEqual([
			{
				workerId: 9,
				shardId: 0,
				type: 'RECEIVE_PAYLOAD',
				payload: expect.objectContaining({
					t: 'PLUGIN_TEST_EVENT',
					d: { value: 'worker' },
				}),
			},
		]);
	});

	test('does not send vetoed worker gateway dispatch packets to the parent', async () => {
		const messages: unknown[] = [];
		const plugin = createPlugin({
			name: 'worker-gateway-dispatch-veto',
			register(api) {
				api.gateway.onDispatch(() => null);
			},
		});
		const client = new WorkerClient({
			getRC: runtimeConfig,
			plugins: [plugin],
			postMessage: body => messages.push(body),
			sendPayloadToParent: true,
		});
		setWorkerData(client, 9);
		const shard = client.createShard(0, { info: gatewayInfo(), compress: false });

		await shard.options.handlePayload(0, {
			op: GatewayOpcodes.Dispatch,
			t: 'PLUGIN_TEST_EVENT',
			s: 1,
			d: { value: 'start' },
		} as never);

		expect(messages).toEqual([]);
	});

	test('attributes gateway dispatch interceptor failures to the failing plugin', async () => {
		const first = createPlugin({
			name: 'first-gateway-dispatch',
			register(api) {
				api.gateway.onDispatch((_packet, next) => next());
			},
		});
		const bad = createPlugin({
			name: 'bad-gateway-dispatch',
			register(api) {
				api.gateway.onDispatch(() => {
					throw new Error('dispatch boom');
				});
			},
		});
		const client = createGatewayClient([first, bad]);

		await expect(
			runGatewayPacket(
				client,
				{ op: GatewayOpcodes.Dispatch, t: 'PLUGIN_TEST_EVENT', s: 1, d: { value: 'start' } } as never,
				7,
			),
		).rejects.toMatchObject({
			plugin: 'bad-gateway-dispatch',
			phase: 'gateway.onDispatch',
		});
	});

	test('restores setup-scoped shared overrides on close', async () => {
		const disposed: string[] = [];
		const key = createSharedKey<{ owner: string }>()('restore-shared');
		const owner = createPlugin({
			name: 'shared-owner',
			register(api) {
				api.shared.set(key, () => ({ owner: 'base' }));
			},
		});
		const override = createPlugin({
			name: 'shared-override',
			imports: [owner],
			requires: ['plugin:shared-owner'],
			setup(_client, api) {
				api?.shared.set(key, () => ({ owner: 'override' }), {
					async dispose(value) {
						await Promise.resolve();
						disposed.push(value.owner);
					},
					override: true,
				});
			},
		});
		const client = createBaseClient([override]);

		await client.start();
		expect(client.shared.unwrap(key)).toEqual({ owner: 'override' });
		await client.close();
		expect(client.shared.unwrap(key)).toEqual({ owner: 'base' });
		expect(disposed).toEqual(['override']);
	});

	test.each([
		'__proto__',
		'queries',
		'trackMemberCount',
		'guildWrites',
		'withGuildWriteOrder',
		'withoutGuildWriteOrder',
		'adjustMemberCount',
	])('rejects unsafe cache resource key %s and ctx keys', name => {
		expect(() =>
			createBaseClient([
				createPlugin({
					name: 'bad-cache-key',
					register(api) {
						api.cache.resource(name, PluginCacheResource);
					},
				}),
			]),
		).toThrow(/unsafe|reserved/);

		expect(() =>
			createBaseClient([
				createPlugin({
					name: 'bad-ctx-key',
					ctx: { client: () => 'bad' },
				}),
			]),
		).toThrow(/unsafe|reserved/);
	});

	test('isolates plugin cache resource packet handler failures', async () => {
		const calls: string[] = [];
		const logger = { error: vi.fn() };
		const bad = createPlugin({
			name: 'bad-cache-packet',
			register(api) {
				api.cache.resource('badPacket', PluginCacheResource, {
					onPacket() {
						throw new Error('packet boom');
					},
				});
			},
		});
		const good = createPlugin({
			name: 'good-cache-packet',
			register(api) {
				api.cache.resource('goodPacket', PluginCacheResource, {
					onPacket() {
						calls.push('good');
					},
				});
			},
		});
		const client = createBaseClient([bad, good]);
		client.logger = logger as never;
		client.refreshPluginContributions();

		await client.cache.onPacket({ t: 'RESUMED', op: GatewayOpcodes.Dispatch, s: 1, d: {} } as never);

		expect(calls).toEqual(['good']);
		expect(logger.error).toHaveBeenCalledWith(
			'[plugin:bad-cache-packet] cache.resource.onPacket failed',
			expect.any(Error),
		);
	});

	test('keeps disabled cache state when refreshing plugin cache resources', () => {
		const plugin = createPlugin({
			name: 'cache-plugin',
			register(api) {
				api.cache.resource('pluginResource', PluginCacheResource);
			},
		});
		const client = createBaseClient([plugin]);

		client.setServices({ cache: { disabledCache: { users: true } } });
		client.refreshPluginContributions();

		expect(client.cache.users).toBeUndefined();
		expect((client.cache as Cache & { pluginResource?: PluginCacheResource }).pluginResource).toBeInstanceOf(
			PluginCacheResource,
		);
	});

	test('notifies REST observers with readonly request payloads and isolates observer failures', async () => {
		const calls: unknown[] = [];
		const warn = vi.fn();
		const fetch = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'json' } }));
		vi.stubGlobal('fetch', fetch);
		const bad = createPlugin({
			name: 'bad-rest',
			register(api) {
				api.rest.observe({
					onRequest() {
						throw new Error('observer failed');
					},
				});
			},
		});
		const good = createPlugin({
			name: 'good-rest',
			register(api) {
				api.rest.observe(
					{
						onRequest(payload) {
							expect(() => ((payload.request.query as Record<string, unknown>).limit = 2)).toThrow();
							calls.push({
								client: payload.client,
								frozen: Object.isFrozen(payload),
								method: payload.method,
								requestFrozen: Object.isFrozen(payload.request),
								queryFrozen: Object.isFrozen(payload.request.query),
								url: payload.url,
							});
						},
						async onSuccess(payload) {
							calls.push({ body: await payload.response.text(), status: payload.response.status });
						},
					},
					{ order: PluginOrder.After },
				);
			},
		});
		const client = createBaseClient([bad, good]);
		client.rest.debugger = { debug: vi.fn(), warn } as never;

		await client.rest.request('GET', '/users/@me', { auth: false, query: { limit: 1 } });

		expect(calls).toEqual([
			{
				client,
				frozen: true,
				method: 'GET',
				requestFrozen: true,
				queryFrozen: true,
				url: '/users/@me?limit=1',
			},
			{ body: '{"ok":true}', status: 200 },
		]);
		expect(warn).toHaveBeenCalledOnce();
	});

	test('runs direct REST observers after plugins before legacy callbacks', async () => {
		const calls: string[] = [];
		const warn = vi.fn();
		const fetch = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'json' } }));
		vi.stubGlobal('fetch', fetch);
		const plugin = createPlugin({
			name: 'plugin-rest',
			register(api) {
				api.rest.observe({
					onRequest(payload) {
						calls.push(`plugin-request:${Object.isFrozen(payload)}`);
					},
					onSuccess() {
						calls.push('plugin-success');
					},
				});
			},
		});
		const client = createBaseClient([plugin]);
		client.rest.debugger = { debug: vi.fn(), warn } as never;
		client.rest.onSuccessRequest = () => {
			calls.push('legacy-success');
		};
		const disposeRemoved = client.rest.observe({
			onRequest() {
				calls.push('removed');
			},
		});
		disposeRemoved();
		disposeRemoved();
		client.rest.observe({
			onRequest(payload) {
				calls.push(`direct-request:${payload.client === client}:${Object.isFrozen(payload.request)}`);
			},
			onSuccess() {
				calls.push('direct-success');
			},
		});
		client.rest.observe({
			onSuccess() {
				calls.push('direct-bad');
				throw new Error('direct observer failed');
			},
		});

		await client.rest.request('GET', '/users/@me', { auth: false, query: { limit: 1 } });

		expect(calls).toEqual([
			'plugin-request:true',
			'direct-request:true:true',
			'plugin-success',
			'direct-success',
			'direct-bad',
			'legacy-success',
		]);
		expect(warn).toHaveBeenCalledOnce();
	});

	test('runs hooks in order, supports disposers, and reports hook failures without skipping siblings', async () => {
		const calls: string[] = [];
		const errors: unknown[] = [];
		const warn = vi.fn();
		const plugin = createPlugin({
			name: 'hooks',
			register(api) {
				api.events.onError((error, name) => errors.push({ error, name }));
				api.hooks.on('plugins:ready', () => calls.push('after'), { order: PluginOrder.After });
				api.hooks.on('plugins:ready', () => calls.push('before'), { order: PluginOrder.Before });
				api.hooks.on('plugins:ready', () => {
					throw new Error('hook failed');
				});
				const dispose = api.hooks.on('plugins:ready', () => calls.push('disposed'));
				dispose();
			},
		});
		const client = createBaseClient([plugin]);
		client.logger = { warn } as never;

		await runPluginHooks(client, 'plugins:ready', client);

		expect(calls).toEqual(['before', 'after']);
		expect(errors).toEqual([
			expect.objectContaining({
				name: 'hook:plugins:ready',
				error: expect.objectContaining({
					name: 'SeyfertPluginError',
					plugin: 'hooks',
					phase: 'hook:plugins:ready',
				}),
			}),
		]);
		expect(warn).toHaveBeenCalledWith(
			'<Client>.hooks.onFail',
			expect.objectContaining({ plugin: 'hooks' }),
			'plugins:ready',
		);
	});

	test('fires lifecycle hook sites during start, reload, and close', async () => {
		const calls: string[] = [];
		const plugin = createPlugin({
			name: 'lifecycle-hooks',
			register(api) {
				api.hooks.on('plugins:setupComplete', () => calls.push('setup-complete'));
				api.hooks.on('plugins:ready', () => calls.push('ready'));
				api.hooks.on('commands:beforeLoad', (_client, dir) => calls.push(`before:${dir ?? ''}`));
				api.hooks.on('commands:afterLoad', metadata => calls.push(`commands:${metadata.kind}`));
				api.hooks.on('components:beforeLoad', (_client, dir) => calls.push(`components-before:${dir ?? ''}`));
				api.hooks.on('components:afterLoad', metadata => calls.push(`components:${metadata.kind}`));
				api.hooks.on('client:close', () => calls.push('close'));
			},
		});
		const client = createBaseClient([plugin]);
		client.loadCommands = async () => {};
		client.loadComponents = async () => {};

		await client.start({ commandsDir: 'commands' });
		await client.reloadPluginContributions();
		await client.close();

		expect(calls).toEqual([
			'setup-complete',
			'ready',
			'before:commands',
			'commands:commands',
			'components-before:',
			'components:components',
			'commands:commands',
			'components:components',
			'close',
		]);
	});

	test('rejects plugin contribution mutations during teardown', async () => {
		const plugin = createPlugin({
			name: 'teardown-mutator',
			teardown(_client, api) {
				(api as never as { commands: { add(command: typeof PluginPing): void } }).commands.add(PluginPing);
			},
		});
		const client = createBaseClient([plugin]);

		await client.start();

		await expect(client.close()).rejects.toMatchObject({
			errors: [
				expect.objectContaining({
					message: expect.stringMatching(/cannot mutate plugin contributions during teardown/),
				}),
			],
			name: 'SeyfertPluginAggregateError',
		});
	});

	test('registers plugin shared values and resolves them lazily through unwrap', () => {
		const calls: string[] = [];
		const ledgerKey = createSharedKey<{ readBalance(userId: string): number }>()('runtime-ledger');
		const plugin = createPlugin({
			name: 'shared',
			register(api) {
				api.shared.set(ledgerKey, () => {
					calls.push('create shared');
					return { readBalance: () => 100 };
				});
			},
		});
		const client = createBaseClient([plugin]);

		expect(client.shared.has(ledgerKey)).toBe(true);
		expect(calls).toEqual([]);
		expect(client.shared.unwrap(ledgerKey).readBalance('user')).toBe(100);
		expect(client.shared.get(ledgerKey)).toBe(client.shared.get('runtime-ledger' as never));
		expect(calls).toEqual(['create shared']);
	});
});
