import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPropertyAccessExpression, type Node, ScriptTarget, type SourceFile } from 'typescript/ast';
import { API, type Checker, ModuleKind, ModuleResolutionKind, type Type, TypeFlags } from 'typescript/async';
import { createFileSystemLayer } from 'typescript/fs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

type TypeSnapshot = {
	readonly isAny: boolean;
	readonly text: string;
};

const isAnyType = (type: Type) => (type.flags & TypeFlags.Any) !== 0;

const sharedCompilerOptions = {
	esModuleInterop: true,
	module: ModuleKind.CommonJS,
	moduleResolution: ModuleResolutionKind.Node10,
	noEmit: true,
	paths: {
		seyfert: [join(process.cwd(), 'lib', 'index.d.ts')],
		'seyfert/*': [join(process.cwd(), '*')],
	},
	skipLibCheck: true,
	strict: true,
	target: ScriptTarget.ESNext,
	types: ['node'],
};

const getPropertyTypesBeforeDiagnostics = async (
	sourceFile: SourceFile,
	checker: Checker,
	property: 'client' | 't',
): Promise<TypeSnapshot[]> => {
	const nodes: Node[] = [];

	const visit = (node: Node) => {
		if (isPropertyAccessExpression(node) && node.name.text === property) nodes.push(node);
		node.forEachChild(visit);
	};

	visit(sourceFile);
	const types = await checker.getTypeAtLocation(nodes);
	return Promise.all(types.map(async type => ({ isAny: isAnyType(type), text: await checker.typeToString(type) })));
};

describe('command context client and registry inference', () => {
	let api: API;
	let sharedSnapshot: Awaited<ReturnType<API['createSnapshot']>>;
	let programs: NonNullable<Awaited<ReturnType<API['createSnapshot']>>['operation']['createdPrograms']>;
	const root = join(tmpdir(), 'seyfert-context-inference');
	const file = (relative: string) => join(root, relative);

	beforeAll(async () => {
		api = new API();
		const middlewareFiles = (guild: boolean) => {
			const dir = guild ? 'mw-guild' : 'mw-base';
			return {
				[`${dir}/middlewares.ts`]: `import {
	createMiddleware,
	createStringOption,
	type ${guild ? 'GuildCommandContext as CommandContext' : 'CommandContext'},
	type ${guild ? 'GuildComponentContext as ComponentContext' : 'ComponentContext'},
	type ${guild ? 'GuildEntryPointContext as EntryPointContext' : 'EntryPointContext'},
	type ${guild ? 'GuildMenuCommandContext as MenuCommandContext' : 'MenuCommandContext'},
	type MessageCommandInteraction,
	type ${guild ? 'GuildModalContext as ModalContext' : 'ModalContext'},
	type UserStructure,
	type MessageStructure,
} from "seyfert";

const options = {
	team: createStringOption({ description: "Team", required: true }),
};

const teamOnly = createMiddleware<{ teamId: string }, CommandContext<typeof options>>(({ context, next }) => {
	const teamId: string = context.options.team;
	// @ts-expect-error command options retain their declared value type.
	const invalidTeam: number = context.options.team;
	// @ts-expect-error a context without middleware names has no middleware metadata.
	context.metadata.teamOnly;
	if (context.inGuild()) {
		const guildId: string = context.guildId;
		void guildId;
	}
	next({ teamId });
});

const menuOnly = createMiddleware<{ menu: true }, MenuCommandContext<MessageCommandInteraction>>(
	({ context, next }) => {
		const target: MessageStructure = context.target;
		// @ts-expect-error a message target is not a user.
		const invalidTarget: UserStructure = context.target;
		void target;
		next({ menu: true });
	},
);
const componentOnly = createMiddleware<{ component: true }, ComponentContext<"StringSelect", never, ("red" | "blue")[]>>(({ context, next }) => {
	const value: "red" | "blue" = context.interaction.values[0];
	// @ts-expect-error select values keep the supplied literals.
	const invalidValue: "green" = context.interaction.values[0];
	void value;
	next({ component: true });
});
const modalOnly = createMiddleware<{ modal: true }, ModalContext>(({ next }) => next({ modal: true }));
const entryPointOnly = createMiddleware<{ entryPoint: true }, EntryPointContext>(({ next }) =>
	next({ entryPoint: true }),
);

export const middlewares = { teamOnly, menuOnly, componentOnly, modalOnly, entryPointOnly };
`,
				[`${dir}/start.ts`]: `import { middlewares } from "./middlewares";

declare module "seyfert" {
	interface SeyfertRegistry {
		middlewares: typeof middlewares;
	}
}
`,
				[`${dir}/command.ts`]: `import "./start";
import type {
	CommandContext, CommandMetadata, ComponentContext, EntryPointContext, MenuCommandContext, ModalContext,
	GuildCommandContext, GuildComponentContext, GuildEntryPointContext, GuildMenuCommandContext, GuildModalContext,
	MessageCommandInteraction, ResolvedRegisteredMiddlewares,
} from "seyfert";

type ContextWithMetadata<M extends keyof ResolvedRegisteredMiddlewares> =
	| CommandContext<{}, M> | GuildCommandContext<{}, M>
	| ComponentContext<"Button", M> | GuildComponentContext<"Button", M>
	| EntryPointContext<M> | GuildEntryPointContext<M>
	| MenuCommandContext<MessageCommandInteraction, M> | GuildMenuCommandContext<MessageCommandInteraction, M>
	| ModalContext<M> | GuildModalContext<M>;

function readMetadata<M extends keyof ResolvedRegisteredMiddlewares>(context: ContextWithMetadata<M>): CommandMetadata<M> {
	return context.metadata;
}


declare const ctx: CommandContext<{}, "teamOnly" | "menuOnly" | "componentOnly" | "modalOnly" | "entryPointOnly">;
const teamId: string = ctx.metadata.teamOnly.teamId;
const menu: true = ctx.metadata.menuOnly.menu;
const component: true = ctx.metadata.componentOnly.component;
const modal: true = ctx.metadata.modalOnly.modal;
const entryPoint: true = ctx.metadata.entryPointOnly.entryPoint;
declare const metadata: CommandMetadata<"teamOnly">;
const metadataTeamId: string = metadata.teamOnly.teamId;
// @ts-expect-error inferred metadata preserves the callback payload.
const invalidTeamId: number = ctx.metadata.teamOnly.teamId;
// @ts-expect-error normal contexts reject middleware names absent from the registry.
type InvalidContext = CommandContext<{}, "missing">;
// @ts-expect-error metadata rejects middleware names absent from the registry.
type InvalidMetadata = CommandMetadata<"missing">;
void teamId;
void menu;
void component;
void modal;
void entryPoint;
void metadataTeamId;
`,
				[`${dir}/completions.ts`]: `import "./start";
import { Client, Middlewares, middlewares as collectMiddlewares, type CommandContext, type CommandMetadata } from "seyfert";
import { middlewares as registeredMiddlewares } from "./middlewares";

declare class TestCommand {}
Middlewares([/* decorator */ ""])(TestCommand);
collectMiddlewares(/* helper */ "");
new Client({ globalMiddlewares: [/* global */ ""] });
new Client().setServices({
	middlewares: { /* services */ "": registeredMiddlewares.teamOnly },
});
type ContextCompletion = CommandContext<{}, /* context */ "">;
type MetadataCompletion = CommandMetadata</* metadata */ "">;
`,
			};
		};

		const files: Record<string, string> = {
			// Mirrors a real consumer entrypoint: a single SeyfertRegistry augmentation registering
			// self-referential client + langs resolved through a circular module graph.
			'circular/index.ts': 'export * from "./start";\n',
			'circular/middlewares.ts': 'export const middlewares = {};\n',
			'circular/langs/en.ts': `export default {
	commands: {
		ping: { content: "Pong" },
	},
	greeting: (name: string) => "Hi " + name,
};
`,
			'circular/start.ts': `import { Client, type ParseClient, type ParseLocales } from "seyfert";
import { middlewares } from "./middlewares";

export let client: Client<true>;
declare const typedClient: Client<true>;
const parsedClient: ParseClient<Client<true>> = typedClient;
void parsedClient;

declare module "seyfert" {
	interface SeyfertRegistry {
		client: ParseClient<Client<true>>;
		middlewares: typeof middlewares;
		langs: ParseLocales<typeof import("./langs/en")["default"]>;
	}
}
`,
			'circular/client-utils.ts': `import type { AutocompleteInteraction } from "seyfert";
import { client } from "./index";

export async function campaignAutocomplete(ctx: AutocompleteInteraction) {
	await client.messages.write("123", { content: "ok" });
	return ctx.respond([]);
}
`,
			'circular/command.ts': `import { createStringOption, type AutocompleteInteraction, type GuildCommandContext } from "seyfert";
import { campaignAutocomplete } from "./client-utils";

const options = {
	campaign: createStringOption({
		autocomplete: async (interaction: AutocompleteInteraction) => campaignAutocomplete(interaction),
		description: "Campaign",
		required: true,
	}),
};

declare const ctx: GuildCommandContext<typeof options>;
ctx.client.messages.write(ctx.channelId, { content: "ok" });
const reply = ctx.t.commands.ping.content.get();
const greeting = ctx.t.greeting("world").get();
void reply;
void greeting;
`,
			// Only reads ctx.t, so the locale type is resolved before anything touches ctx.client.
			'circular/locale.ts': `import type { CommandContext } from "seyfert";
import { campaignAutocomplete } from "./client-utils";

void campaignAutocomplete;
declare const ctx: CommandContext;
const reply = ctx.t.commands.ping.content.get();
const greeting = ctx.t.greeting("world").get();
void reply;
void greeting;
`,
			'invalid/start.ts': `import type { BaseClient } from "seyfert/lib/client/base";

declare module "seyfert" {
	interface SeyfertRegistry {
		client: Pick<BaseClient, "messages" | "rest" | "logger"> & { fake: 1 };
	}
}
`,
			'invalid/command.ts': `import "./start";
import type { CommandContext } from "seyfert";

declare const ctx: CommandContext;
ctx.client.messages.write("123", { content: "ok" });
ctx.client.fake;
`,
			'variants/direct.ts': `import type { Client, CommandContext } from "seyfert";

declare module "seyfert" {
	interface SeyfertRegistry {
		client: Client<true>;
	}
}

declare const ctx: CommandContext;
ctx.client.gateway.values();
ctx.client.events.load("events");
ctx.client.messages.write("123", { content: "ok" });
`,
			'variants/gateway.ts': `import type { Client, CommandContext, ParseClient } from "seyfert";

declare module "seyfert" {
	interface SeyfertRegistry {
		client: ParseClient<Client<true>>;
	}
}

declare const ctx: CommandContext;
ctx.client.gateway.values();
ctx.client.events.load("events");
ctx.client.messages.write("123", { content: "ok" });
`,
			'variants/http.ts': `import type { CommandContext, HttpClient, ParseClient } from "seyfert";

declare module "seyfert" {
	interface SeyfertRegistry {
		client: ParseClient<HttpClient>;
	}
}

declare const ctx: CommandContext;
ctx.client.messages.write("123", { content: "ok" });
ctx.client.rest;
ctx.client.logger;
`,
			'variants/worker.ts': `import type { CommandContext, ParseClient, WorkerClient } from "seyfert";

declare module "seyfert" {
	interface SeyfertRegistry {
		client: ParseClient<WorkerClient<true>>;
	}
}

declare const ctx: CommandContext;
ctx.client.events.load("events");
ctx.client.messages.write("123", { content: "ok" });
`,
			'variants/extended.ts': `import type { Client, CommandContext, ParseClient } from "seyfert";

declare module "seyfert" {
	interface SeyfertRegistry {
		client: { custom: number } & ParseClient<Client<true>>;
	}
}

declare const ctx: CommandContext;
ctx.client.custom;
ctx.client.gateway.values();
ctx.client.messages.write("123", { content: "ok" });
`,
			...middlewareFiles(false),
			...middlewareFiles(true),
		};

		const entries = [
			'circular/command.ts',
			'invalid/command.ts',
			'variants/direct.ts',
			'variants/gateway.ts',
			'variants/http.ts',
			'variants/worker.ts',
			'variants/extended.ts',
			'mw-base/command.ts',
			'mw-base/completions.ts',
			'mw-guild/command.ts',
			'circular/locale.ts',
		];

		sharedSnapshot = await api.createSnapshot({
			fileSystem: createFileSystemLayer(Object.entries(files).map(([relative, content]) => [file(relative), content])),
			createPrograms: entries.map(relative => ({
				rootFiles: [file(relative)],
				compilerOptions: sharedCompilerOptions,
			})),
		});
		if (!sharedSnapshot.operation.createdPrograms) throw new Error('Snapshot programs were not created');
		programs = sharedSnapshot.operation.createdPrograms;
	});

	afterAll(async () => {
		await sharedSnapshot?.[Symbol.asyncDispose]();
		await api?.[Symbol.asyncDispose]();
	});

	test('keeps ctx.client typed while resolving circular consumer module augmentation', async () => {
		const program = programs[0];
		const checker = program.getProject().checker;
		const sourceFile = await program.getSourceFile(file('circular/command.ts'));
		if (!sourceFile) throw new Error('Fixture command source was not loaded');

		const clientTypes = await getPropertyTypesBeforeDiagnostics(sourceFile, checker, 'client');
		expect(clientTypes).toHaveLength(1);
		expect(clientTypes[0]?.text).toBe('UsingClient');
		expect(clientTypes[0]?.isAny).toBe(false);

		expect(await program.getSemanticDiagnostics()).toHaveLength(0);
	});

	test('keeps ctx.t typed while resolving circular consumer module augmentation', async () => {
		const program = programs[10];
		const checker = program.getProject().checker;
		const sourceFile = await program.getSourceFile(file('circular/locale.ts'));
		if (!sourceFile) throw new Error('Fixture locale source was not loaded');

		// ctx.t must resolve to the registered locale proxy, not collapse to `{}` (untyped).
		const localeTypes = await getPropertyTypesBeforeDiagnostics(sourceFile, checker, 't');
		expect(localeTypes.length).toBeGreaterThanOrEqual(1);
		for (const localeType of localeTypes) {
			expect(localeType.isAny).toBe(false);
			expect(localeType.text).not.toBe('{}');
		}

		expect(await program.getSemanticDiagnostics()).toHaveLength(0);
	});

	test('ignores arbitrary client registry types not created with ParseClient', async () => {
		const diagnostics = await programs[1].getSemanticDiagnostics();
		expect(diagnostics.some(diagnostic => diagnostic.code === 2339 && diagnostic.text.includes('fake'))).toBe(true);
	});

	test('keeps direct Client and documented ParseClient variants compatible', async () => {
		for (const program of programs.slice(2, 7)) {
			expect(await program.getSemanticDiagnostics()).toHaveLength(0);
		}
	});

	test('registers base middleware contexts without circular inference and keeps public completions', async () => {
		const [commandProgram, completionsProgram] = programs.slice(7, 9);

		expect((await commandProgram.getSemanticDiagnostics()).map(diagnostic => diagnostic.text)).toEqual([]);

		const project = completionsProgram.getProject();
		const completionsFile = file('mw-base/completions.ts');
		const completionsSource = (await project.program.getSourceFile(completionsFile))!.text;
		const languageService = project.languageService;
		const expected = ['componentOnly', 'entryPointOnly', 'menuOnly', 'modalOnly', 'teamOnly'];

		for (const marker of ['decorator', 'helper', 'global', 'services', 'context', 'metadata']) {
			const markerPosition = completionsSource.indexOf(`/* ${marker} */`);
			const quotePosition = completionsSource.indexOf('"', markerPosition);
			const completions = await languageService.getCompletionsAtPosition(completionsFile, quotePosition + 1, {});
			const middlewareNames = completions?.entries
				.map(entry => entry.name)
				.filter(name => expected.includes(name))
				.sort();

			expect(middlewareNames, marker).toEqual(expected);
		}
	});

	test('registers guild middleware contexts without circular inference', async () => {
		const program = programs[9];
		expect((await program.getSemanticDiagnostics()).map(diagnostic => diagnostic.text)).toEqual([]);
	});
});
