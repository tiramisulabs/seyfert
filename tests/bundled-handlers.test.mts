import { describe, expect, test, vi } from 'vitest';
import {
	AutoLoad,
	Client,
	Command,
	ComponentCommand,
	createPlugin,
	Declare,
	ModalCommand,
	SubCommand,
	WorkerClient,
} from '../src';

@AutoLoad()
@Declare({ name: 'admin', description: 'Administration' })
class Admin extends Command {
	__t = { name: undefined, description: 'adminDescription' };
}

@Declare({ name: 'kick', description: 'Kick a member' })
class Kick extends SubCommand {
	run() {}
}

class Button extends ComponentCommand {
	componentType = 'Button' as const;
	customId = 'confirm';
	run() {}
}

class Modal extends ModalCommand {
	customId = 'reason';
	run() {}
}

describe('bundled handlers', () => {
	test('starts in handler order, filters before import and scopes AutoLoad to the parent directory', async () => {
		const calls: string[] = [];
		const plugin = createPlugin({
			name: 'observe',
			register(api) {
				api.hooks.on('commands:beforeLoad', () => calls.push('before'));
				api.hooks.on('events:beforeLoad', (_, dir) => calls.push(dir ?? 'before events'));
				api.hooks.on('events:afterLoad', (_, dir) => calls.push(dir ?? 'after events'));
				api.handlers.transform((_, { kind }) => {
					calls.push(kind);
				});
			},
		});
		const ignored = vi.fn(async () => ({ default: Admin }));
		const client = new Client({
			plugins: [plugin],
			getRC: () => ({
				token: 'test',
				locations: {
					base: 'missing',
					commands: 'commands',
					events: 'events',
					langs: 'langs',
					components: 'components',
				},
			}),
			modules: {
				langs: {
					'./langs/en-US.json': async () => {
						calls.push('lang');
						return { default: { adminDescription: 'Manage members' } };
					},
				},
				commands: {
					'../commands/admin/index.ts': async () => {
						calls.push('import');
						return { named: Admin };
					},
					'../commands/admin/members/kick.ts': async () => ({ named: Kick }),
					'../commands/administrator/other.ts': async () => ({ named: Kick }),
					'../commands/types.d.ts': ignored,
				},
				components: {
					'./components/button.js': async () => ({ default: Button }),
					'./components/modal.ts': async () => ({ default: Modal }),
				},
				events: {
					'./events/ready.ts': async () => ({ default: { data: { name: 'botReady' }, run() {} } }),
				},
			},
		});
		client.commands.onFile = file => [file.named];
		// Avoid gateway discovery when starting offline.
		client.gateway = {} as never;
		await client.start({}, false);

		expect(ignored).not.toHaveBeenCalled();
		expect(calls).toEqual([
			'lang',
			'before',
			'import',
			'command',
			'component',
			'modal',
			'before events',
			'event',
			'after events',
		]);
		expect(client.commands.values).toMatchObject([
			{ name: 'admin', description_localizations: { 'en-US': 'Manage members' }, options: [{ name: 'kick' }] },
		]);
		expect(client.components.commands.map(command => command.customId)).toEqual(['confirm', 'reason']);
		expect(client.events.values.BOT_READY?.data.name).toBe('botReady');

		const unsupported = { code: 'RELOAD_NOT_SUPPORTED' };
		await expect(client.commands.values[0]!.reload()).rejects.toMatchObject(unsupported);
		await expect(client.commands.reload('admin')).rejects.toMatchObject(unsupported);
		await expect(client.commands.reloadFiles(false)).resolves.toMatchObject({
			reloaded: [],
			failed: [{ error: unsupported }],
		});
		await expect(client.components.reload('button')).rejects.toMatchObject(unsupported);
		await expect(client.events.reload('BOT_READY')).rejects.toMatchObject(unsupported);
		await expect(client.langs.reload('en-US')).rejects.toMatchObject(unsupported);
	});

	test('reports only pending imports once and still registers slow events', async () => {
		const client = new Client();
		const warn = vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
		const gate = Promise.withResolvers<void>();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const loading = client.events.load({
				'ready.ts': async () => ({ default: { data: { name: 'ready' }, run() {} } }),
				'slow.ts': async () => {
					await gate.promise;
					return { default: { data: { name: 'messageCreate' }, run() {} } };
				},
			});
			await vi.advanceTimersByTimeAsync(2999);
			expect(warn).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(6000);
			expect(warn).toHaveBeenCalledOnce();
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('slow.ts'));
			expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('ready.ts'));
			gate.resolve();
			await loading;
			expect(client.events.values.MESSAGE_CREATE).toBeDefined();
		} finally {
			gate.resolve();
			vi.useRealTimers();
			warn.mockRestore();
		}
	});

	test('treats an empty map as authoritative and preserves the previous commands on import failure', async () => {
		const failure = new Error('module evaluation failed');
		const client = new Client({
			modules: {
				commands: {
					'broken.ts': async () => {
						throw failure;
					},
				},
				components: {},
			},
		});
		client.commands.set([Admin]);
		await client.loadComponents();
		const error = vi.spyOn(client.logger, 'error').mockImplementation(() => {});
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			await expect(client.loadCommands()).rejects.toBe(failure);
			expect(error).toHaveBeenCalledWith(expect.stringContaining('broken.ts'));
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
			error.mockRestore();
		}
		expect(client.commands.values.map(command => command.name)).toEqual(['admin']);
	});

	test('loads bundled events in a worker and honors explicit directory overrides', async () => {
		const load = vi.fn(async () => ({ default: { data: { name: 'messageCreate' }, run() {} } }));
		const client = new WorkerClient({ modules: { events: { 'message.ts': load } } });
		await client.loadEvents();
		expect(client.events.values.MESSAGE_CREATE?.data.name).toBe('messageCreate');
		await expect(client.loadEvents('missing-explicit-directory')).rejects.toMatchObject({ code: 'ENOENT' });
		expect(load).toHaveBeenCalledTimes(1);
	});
});
