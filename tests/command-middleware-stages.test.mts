import { apiUser, createMockBot, mockWorld } from '@slipher/testing';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
	ApplicationCommandType,
	Command,
	type CommandContext,
	ComponentCommand,
	type ComponentContext,
	ContextMenuCommand,
	createMiddleware,
	createStringOption,
	Declare,
	EntryPointCommand,
	EntryPointCommandHandlerType,
	type EntryPointContext,
	type MenuCommandContext,
	type MiddlewareStage,
	Middlewares,
	type OKFunction,
	Options,
	SubCommand,
	type UserCommandInteraction,
} from '../lib';
import { HandleCommand } from '../lib/commands/handle';

const trace: string[] = [];
const developer = apiUser({ id: 'developer' });

function traced(label: string, stage?: MiddlewareStage) {
	return createMiddleware<void>(
		({ next }) => {
			trace.push(label);
			next();
		},
		{ stage },
	);
}

const middlewares = {
	globalBeforePermissions: traced('global:beforePermissions', 'beforePermissions'),
	globalBeforeOptions: traced('global:beforeOptions', 'beforeOptions'),
	globalAfterOptions: traced('global:afterOptions'),
	commandBeforePermissions: traced('command:beforePermissions', 'beforePermissions'),
	commandBeforeOptions: traced('command:beforeOptions', 'beforeOptions'),
	commandAfterOptions: traced('command:afterOptions', 'afterOptions'),
	guildConfig: createMiddleware<{ disabled: boolean }>(
		({ next }) => {
			trace.push('guildConfig');
			next({ disabled: false });
		},
		{ stage: 'beforePermissions' },
	),
	logger: createMiddleware<void>(({ context, next }) => {
		trace.push(`logger:${JSON.stringify(context.globalMetadata)}`);
		next();
	}),
	disabled: createMiddleware<void, CommandContext>(
		({ context, stop }) => {
			trace.push(`disabled:${context.fullCommandName}`);
			stop('disabled here');
		},
		{ stage: 'beforeOptions' },
	),
};

// Declared out of stage order on purpose: the stage, not the array position, decides when each one runs.
const globalStages = ['globalAfterOptions', 'globalBeforeOptions', 'globalBeforePermissions'] as never;

function tracedOption() {
	return createStringOption({
		description: 'Target',
		required: true,
		value({ value }, ok: OKFunction<string>) {
			trace.push(`option:${value}`);
			ok(value);
		},
	});
}

@Declare({
	name: 'staged',
	description: 'Staged command',
	defaultMemberPermissions: ['ManageGuild'],
	botPermissions: ['SendMessages'],
})
@Options({ target: tracedOption() })
@Middlewares(['commandAfterOptions', 'commandBeforeOptions', 'commandBeforePermissions'] as never)
class StagedCommand extends Command {
	onBeforeOptions() {
		trace.push('onBeforeOptions');
	}

	onBeforeMiddlewares() {
		trace.push('onBeforeMiddlewares');
	}

	run(context: CommandContext<{ target: ReturnType<typeof tracedOption> }>) {
		trace.push(`run:${context.options.target}`);
		return context.write({ content: 'staged ran' });
	}
}

@Declare({ name: 'blocked', description: 'Blocked command' })
@Options({ target: tracedOption() })
@Middlewares(['disabled', 'commandAfterOptions'] as never)
class BlockedCommand extends Command {
	onBeforeOptions() {
		trace.push('onBeforeOptions');
	}

	onOptionsError() {
		trace.push('onOptionsError');
	}

	onMiddlewaresError(_context: CommandContext, error: string, metadata: unknown) {
		trace.push(`denied:${error}:${JSON.stringify(metadata)}`);
	}

	run() {
		trace.push('run');
	}
}

@Declare({ name: 'required', description: 'Required option command' })
@Options({ target: tracedOption() })
class RequiredOptionCommand extends Command {
	onBeforeOptions() {
		trace.push('onBeforeOptions');
	}

	onOptionsError() {
		trace.push('onOptionsError');
	}

	run() {
		trace.push('run');
	}
}

@Declare({ name: 'child', description: 'Child command' })
@Options({ target: tracedOption() })
@Middlewares(['pathProbe'] as never)
class ChildCommand extends SubCommand {
	run(context: CommandContext<{ target: ReturnType<typeof tracedOption> }>) {
		trace.push(`run:${context.fullCommandName}:${context.options.target}`);
		return context.write({ content: 'child ran' });
	}
}

@Declare({ name: 'parent', description: 'Parent command' })
@Options([ChildCommand])
class ParentCommand extends Command {}

@Declare({ name: 'config', description: 'Config command', defaultMemberPermissions: ['ManageGuild'] })
class ConfigCommand extends Command {
	onPermissionsFail(context: CommandContext) {
		trace.push(`onPermissionsFail:${JSON.stringify(context.globalMetadata)}`);
	}

	run() {
		trace.push('run');
	}
}

@Declare({ name: 'Config menu', type: ApplicationCommandType.User, integrationTypes: [] })
class ConfigMenuCommand extends ContextMenuCommand {
	run(context: MenuCommandContext<UserCommandInteraction>) {
		trace.push('menu run');
		return context.write({ content: 'menu ran' });
	}
}

class ConfigButton extends ComponentCommand {
	componentType = 'Button' as const;
	customId = 'config-button';

	run(context: ComponentContext<'Button'>) {
		trace.push('button run');
		return context.write({ content: 'button ran' });
	}
}

class TracingHandleCommand extends HandleCommand {
	globalStages: MiddlewareStage[] = [];

	override checkMemberPermissions(...args: Parameters<HandleCommand['checkMemberPermissions']>) {
		trace.push('memberPermissions');
		if (args[1].author.id === developer.id) return undefined;
		return super.checkMemberPermissions(...args);
	}

	override checkBotPermissions(...args: Parameters<HandleCommand['checkBotPermissions']>) {
		trace.push('botPermissions');
		if (args[1].author.id === developer.id) return undefined;
		return super.checkBotPermissions(...args);
	}

	override runGlobalMiddlewares(...args: Parameters<HandleCommand['runGlobalMiddlewares']>) {
		this.globalStages.push(args[2] ?? 'afterOptions');
		return super.runGlobalMiddlewares(...args);
	}
}

// Mirrors a dispatcher copied from before stages existed: it runs the global middlewares in one call.
class PreStageHandleCommand extends HandleCommand {
	override async chatInput(
		command: Parameters<HandleCommand['chatInput']>[0],
		_interaction: Parameters<HandleCommand['chatInput']>[1],
		_resolver: Parameters<HandleCommand['chatInput']>[2],
		context: Parameters<HandleCommand['chatInput']>[3],
	) {
		if (typeof (await this.runGlobalMiddlewares(command, context)) === 'boolean') return;
		trace.push('custom run');
	}
}

// Mirrors an override written before stages existed: it forwards only the two original arguments.
class LegacyHandleCommand extends HandleCommand {
	override runGlobalMiddlewares(
		command: Parameters<HandleCommand['runGlobalMiddlewares']>[0],
		context: Parameters<HandleCommand['runGlobalMiddlewares']>[1],
	) {
		trace.push('override');
		return super.runGlobalMiddlewares(command, context);
	}
}

@Declare({
	name: 'staged-entry-point',
	description: 'Staged entry point',
	type: ApplicationCommandType.PrimaryEntryPoint,
	handler: EntryPointCommandHandlerType.AppHandler,
	integrationTypes: [],
	botPermissions: ['SendMessages'],
})
@Middlewares(['commandAfterOptions', 'commandBeforeOptions', 'commandBeforePermissions'] as never)
class StagedEntryPointCommand extends EntryPointCommand {
	run(context: EntryPointContext) {
		trace.push('entry point run');
		return context.write({ content: 'entry point ran' });
	}
}

function createGuildWorld() {
	const world = mockWorld();
	const guild = world.registerGuild({ id: 'guild', ownerId: 'owner', everyonePermissions: [] });
	const channel = guild.registerChannel({ id: 'channel' });
	const member = guild.registerMember({ roles: [], user: developer });
	guild.registerBotMember({ roles: [] });
	return { channel, guild, member, world };
}

describe('middleware stages', () => {
	beforeEach(() => {
		trace.length = 0;
		vi.clearAllMocks();
	});

	test('runs each stage around permissions and options for slash and prefix commands', async () => {
		const { channel, guild, member, world } = createGuildWorld();
		await using bot = await createMockBot({
			commands: [StagedCommand],
			middlewares: middlewares as never,
			globalMiddlewares: globalStages,
			prefixes: ['!'],
			world,
		});
		bot.client.setServices({ handleCommand: TracingHandleCommand });
		// Prefix commands keep checking member permissions before bot permissions.
		const expected = (value: string, permissions: string[]) => [
			'global:beforePermissions',
			'command:beforePermissions',
			...permissions,
			'global:beforeOptions',
			'command:beforeOptions',
			'onBeforeOptions',
			`option:${value}`,
			'onBeforeMiddlewares',
			'global:afterOptions',
			'command:afterOptions',
			`run:${value}`,
		];

		const slash = await bot.slash({
			name: 'staged',
			options: { target: 'slash' },
			channel,
			guildId: guild.id,
			user: member.user,
		});
		expect(slash.content).toBe('staged ran');
		expect(trace).toEqual(expected('slash', ['botPermissions', 'memberPermissions']));

		trace.length = 0;
		const prefix = await bot.say('!staged -target prefix', { channel, guildId: guild.id, user: member.user });
		expect(prefix.content).toBe('staged ran');
		expect(trace).toEqual(expected('prefix', ['memberPermissions', 'botPermissions']));
	});

	test('entry points run the earlier stages around the bot permission check', async () => {
		const { channel, guild, member, world } = createGuildWorld();
		await using bot = await createMockBot({
			commands: [StagedEntryPointCommand],
			middlewares: middlewares as never,
			globalMiddlewares: globalStages,
			world,
		});
		bot.client.setServices({ handleCommand: TracingHandleCommand });

		const result = await bot.entryPoint({ name: 'staged-entry-point', channel, guildId: guild.id, user: member.user });

		expect(result.content).toBe('entry point ran');
		expect(trace).toEqual([
			'global:beforePermissions',
			'command:beforePermissions',
			'botPermissions',
			'global:beforeOptions',
			'command:beforeOptions',
			'global:afterOptions',
			'command:afterOptions',
			'entry point run',
		]);
	});

	test('a denial before options skips option parsing and reports its stage', async () => {
		await using bot = await createMockBot({
			commands: [BlockedCommand],
			middlewares: middlewares as never,
			prefixes: ['!'],
		});
		const argsOptionsParser = vi.spyOn(bot.client.handleCommand, 'argsOptionsParser');
		const denied = `denied:disabled here:${JSON.stringify({ middleware: 'disabled', scope: 'command', stage: 'beforeOptions' })}`;

		await bot.slash({ name: 'blocked', options: { target: 'slash' } });
		expect(trace).toEqual(['disabled:blocked', denied]);

		trace.length = 0;
		// The required option is missing, but the middleware stops the command before it is parsed.
		await bot.say('!blocked');
		expect(trace).toEqual(['disabled:blocked', denied]);
		expect(argsOptionsParser).not.toHaveBeenCalled();
	});

	test('prefix commands call onBeforeOptions before reporting option errors', async () => {
		await using bot = await createMockBot({ commands: [RequiredOptionCommand], prefixes: ['!'] });

		await bot.say('!required');

		expect(trace).toEqual(['onBeforeOptions', 'onOptionsError']);
	});

	test('prefix subcommands keep their command path before the arguments are parsed', async () => {
		const pathProbe = createMiddleware<void, CommandContext>(
			({ context, next }) => {
				trace.push(`probe:${context.fullCommandName}:${context.resolver.getCommand()?.name}`);
				next();
			},
			{ stage: 'beforePermissions' },
		);
		await using bot = await createMockBot({
			commands: [ParentCommand],
			middlewares: { pathProbe } as never,
			prefixes: ['!'],
		});

		const result = await bot.say('!parent child -target value');

		expect(result.content).toBe('child ran');
		expect(trace).toEqual(['probe:parent child:child', 'option:value', 'run:parent child:value']);
	});

	test('beforePermissions metadata reaches permission failures', async () => {
		const { channel, guild, member, world } = createGuildWorld();
		await using bot = await createMockBot({
			commands: [ConfigCommand],
			middlewares: middlewares as never,
			globalMiddlewares: ['logger', 'guildConfig'] as never,
			world,
		});

		await bot.slash({ name: 'config', channel, guildId: guild.id, memberPermissions: [], user: member.user });

		expect(trace).toEqual(['guildConfig', 'onPermissionsFail:{"guildConfig":{"disabled":false}}']);
	});

	test('context menus and components run global middlewares in stage order', async () => {
		await using bot = await createMockBot({
			commands: [ConfigMenuCommand],
			components: [ConfigButton],
			middlewares: middlewares as never,
			globalMiddlewares: ['logger', 'guildConfig'] as never,
		});
		const logged = 'logger:{"guildConfig":{"disabled":false}}';

		await bot.userMenu({ name: 'Config menu', target: developer });
		await bot.clickButton('config-button', { allowSyntheticSource: true });

		expect(trace).toEqual(['guildConfig', logged, 'menu run', 'guildConfig', logged, 'button run']);
	});

	test('custom handlers only see the earlier stages when a middleware uses them', async () => {
		await using bot = await createMockBot({
			commands: [RequiredOptionCommand],
			middlewares: middlewares as never,
			globalMiddlewares: ['logger'] as never,
		});
		bot.client.setServices({ handleCommand: TracingHandleCommand });
		const handle = bot.client.handleCommand as TracingHandleCommand;

		await bot.slash({ name: 'required', options: { target: 'value' } });
		expect(handle.globalStages).toEqual(['afterOptions']);

		handle.globalStages.length = 0;
		bot.client.options.globalMiddlewares = ['logger', 'guildConfig'] as never;
		await bot.slash({ name: 'required', options: { target: 'value' } });
		expect(handle.globalStages).toEqual(['beforePermissions', 'afterOptions']);
	});

	test('overrides that drop the stage argument still run the stage in progress', async () => {
		await using bot = await createMockBot({
			commands: [RequiredOptionCommand],
			middlewares: middlewares as never,
			globalMiddlewares: ['logger', 'guildConfig'] as never,
		});
		bot.client.setServices({ handleCommand: LegacyHandleCommand });

		await bot.slash({ name: 'required', options: { target: 'value' } });

		expect(trace).toEqual([
			'override',
			'guildConfig',
			'onBeforeOptions',
			'option:value',
			'override',
			'logger:{"guildConfig":{"disabled":false}}',
			'run',
		]);
	});

	test('direct calls outside a dispatch still run staged middlewares first', async () => {
		const block = createMiddleware<void>(
			({ stop }) => {
				trace.push('block');
				stop('blocked');
			},
			{ stage: 'beforePermissions' },
		);
		await using bot = await createMockBot({
			commands: [RequiredOptionCommand],
			middlewares: { ...middlewares, block } as never,
			globalMiddlewares: ['logger', 'block'] as never,
		});
		bot.client.setServices({ handleCommand: PreStageHandleCommand });

		await bot.slash({ name: 'required', options: { target: 'value' } });

		expect(trace).toEqual(['block']);
	});

	test('warns once about an unregistered middleware', async () => {
		await using bot = await createMockBot({
			commands: [RequiredOptionCommand],
			middlewares: middlewares as never,
			globalMiddlewares: ['missing', 'guildConfig'] as never,
		});
		const warn = vi.spyOn(bot.client.logger, 'warn').mockImplementation(() => undefined);

		await bot.slash({ name: 'required', options: { target: 'value' } });

		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toContain('"missing"');
		expect(trace).toEqual(['guildConfig', 'onBeforeOptions', 'option:value', 'run']);
	});
});
