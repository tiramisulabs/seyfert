import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { Command, ComponentCommand, SeyfertError } from '../src';
import { BaseClient } from '../src/client/base';

// Fixture files are plain CommonJS and reach the classes under test through globals.
const bases = globalThis as { __ReloadComponentBase?: typeof ComponentCommand; __ReloadCommandBase?: typeof Command };
bases.__ReloadComponentBase = ComponentCommand;
bases.__ReloadCommandBase = Command;

const tempDirs: string[] = [];
afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

function createClient() {
	const client = new BaseClient({
		getRC: () => ({ token: Buffer.from('bot').toString('base64'), locations: { base: '' }, intents: 0 }),
	});
	// The bot setup this fix is for: a file's default export may be a list of classes.
	const onFile = (file: { default?: unknown }) => [file.default ?? []].flat() as never;
	client.components.onFile = onFile;
	client.commands.onFile = onFile;
	return client;
}

async function fixtureDir(prefix: string) {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const components = (version: string) => `
const ComponentCommand = globalThis.__ReloadComponentBase;
exports.default = [
	class extends ComponentCommand { componentType = 'Button'; customId = '${version}-button'; run() {} },
	class extends ComponentCommand { componentType = 'StringSelect'; customId = '${version}-select'; run() {} },
];
`;
const singleComponent = (customId: string) => `
const ComponentCommand = globalThis.__ReloadComponentBase;
exports.default = class extends ComponentCommand { componentType = 'Button'; customId = '${customId}'; run() {} };
`;
const commands = (version: string) => `
const Command = globalThis.__ReloadCommandBase;
exports.default = [
	class extends Command { name = '${version}-first'; description = 'First'; run() {} },
	class extends Command { name = '${version}-second'; description = 'Second'; run() {} },
];
`;
const singleCommand = (name: string) => `
const Command = globalThis.__ReloadCommandBase;
exports.default = class extends Command { name = '${name}'; description = 'Single'; run() {} };
`;

test('reloads a language file through a symlinked directory', async () => {
	const client = createClient();
	const dir = await fixtureDir('seyfert-langs-reload-');
	const alias = join(await fixtureDir('seyfert-langs-link-'), 'alias');
	await symlink(dir, alias, 'junction');
	const file = join(dir, 'en.json');
	await writeFile(file, '{"hello":"old"}');
	await client.langs.load(alias);
	await writeFile(file, '{"hello":"new"}');
	await expect(client.langs.reload('en')).resolves.toEqual({ hello: 'new' });
});

describe('ComponentHandler reload', () => {
	test('reloads every component a file exports through onFile, in place and for named exports', async () => {
		const client = createClient();
		const dir = await fixtureDir('seyfert-components-reload-');
		await writeFile(join(dir, 'a-first.js'), singleComponent('first'));
		await writeFile(join(dir, 'b-many.js'), components('v1'));
		await writeFile(join(dir, 'c-last.js'), singleComponent('last'));
		await client.components.load(dir);
		const ids = () => client.components.commands.map(component => String(component.customId));
		// The load order depends on the runtime's directory listing, so reload is checked against it.
		const loaded = ids();
		expect([...loaded].sort()).toEqual(['first', 'last', 'v1-button', 'v1-select']);

		await writeFile(join(dir, 'b-many.js'), components('v2'));
		const result = await client.components.reloadFiles();
		expect(result.failed).toEqual([]);
		expect([...result.reloaded].sort()).toEqual([
			join(dir, 'a-first.js'),
			join(dir, 'b-many.js'),
			join(dir, 'c-last.js'),
		]);

		const updated = loaded.map(id => id.replace('v1-', 'v2-'));
		expect(ids()).toEqual(updated);
		await expect(client.components.reload('b-many')).resolves.not.toBeNull();
		expect(ids()).toEqual(updated);

		const namedClient = createClient();
		namedClient.components.onFile = file =>
			Object.hasOwn(file, 'default') ? undefined : (Object.values(file) as never);
		const namedDir = await fixtureDir('seyfert-components-reload-named-');
		const named = (version: string) => `
const ComponentCommand = globalThis.__ReloadComponentBase;
exports.Confirm = class extends ComponentCommand { componentType = 'Button'; customId = '${version}-confirm'; run() {} };
exports.Cancel = class extends ComponentCommand { componentType = 'Button'; customId = '${version}-cancel'; run() {} };
`;
		await writeFile(join(namedDir, 'buttons.js'), named('v1'));
		await namedClient.components.load(namedDir);
		await writeFile(join(namedDir, 'buttons.js'), named('v2'));

		await expect(namedClient.components.reloadFiles()).resolves.toMatchObject({ failed: [] });
		expect(namedClient.components.commands.map(component => String(component.customId))).toEqual([
			'v2-confirm',
			'v2-cancel',
		]);
	});

	test('reloads through a symlink and passes each component through the creation callback once', async () => {
		const client = createClient();
		const dir = await fixtureDir('seyfert-components-reload-create-');
		const alias = join(await fixtureDir('seyfert-components-reload-link-'), 'alias');
		await symlink(dir, alias, 'junction');
		const file = join(alias, 'buttons.js');
		await writeFile(file, components('v1'));
		await client.components.load(alias);

		const original = client.components.callback.bind(client.components);
		let calls = 0;
		client.components.callback = (value, create) => {
			calls++;
			return original(value, create);
		};
		await writeFile(file, components('v2'));
		await expect(client.components.reloadFiles()).resolves.toEqual({ reloaded: [file], failed: [] });
		expect(calls).toBe(2);
		expect(client.components.commands.map(command => command.customId)).toEqual(['v2-button', 'v2-select']);
	});

	test('keeps failing or empty files intact and stops on first failure by default', async () => {
		const client = createClient();
		const dir = await fixtureDir('seyfert-components-reload-fail-');
		const broken = join(dir, 'broken.js');
		const emptied = join(dir, 'emptied.js');
		await writeFile(broken, components('v1'));
		await writeFile(emptied, singleComponent('kept'));
		await client.components.load(dir);
		const ids = () => client.components.commands.map(component => String(component.customId));
		const loaded = ids();

		await writeFile(broken, "throw new Error('syntax went wrong');\n");
		await writeFile(emptied, 'module.exports = {};\n');
		const result = await client.components.reloadFiles(false);

		expect(result.reloaded).toEqual([]);
		expect(result.failed.map(failure => failure.path).sort()).toEqual([broken, emptied]);
		const failure = (path: string) => result.failed.find(entry => entry.path === path)?.error;
		expect(failure(broken)).toBeInstanceOf(Error);
		expect(SeyfertError.is(failure(emptied), 'RELOAD_EMPTY')).toBe(true);
		expect(ids()).toEqual(loaded);
		await expect(client.components.reload('emptied')).resolves.toBeNull();
		expect(client.components.commands).toHaveLength(3);

		const stopClient = createClient();
		const stopDir = await fixtureDir('seyfert-components-reload-stop-');
		await writeFile(join(stopDir, 'a-broken.js'), singleComponent('first'));
		await writeFile(join(stopDir, 'b-later.js'), singleComponent('later-v1'));
		await stopClient.components.load(stopDir);
		const stopIds = () => stopClient.components.commands.map(component => String(component.customId));
		const stopLoaded = stopIds();
		const laterReloadsFirst = stopLoaded.indexOf('later-v1') < stopLoaded.indexOf('first');

		await writeFile(join(stopDir, 'a-broken.js'), "throw new Error('broken');\n");
		await writeFile(join(stopDir, 'b-later.js'), singleComponent('later-v2'));
		await expect(stopClient.components.reloadAll()).rejects.toSatisfy(
			error =>
				SeyfertError.is(error, 'RELOAD_FAILED') && (error.metadata?.failed as unknown[] | undefined)?.length === 1,
		);
		expect(stopIds()).toEqual(stopLoaded.map(id => (laterReloadsFirst ? id.replace('-v1', '-v2') : id)));
	});
});

describe('CommandHandler reload', () => {
	test('reloads multi-export files in place and handles removed or renamed exports', async () => {
		const client = createClient();
		const dir = await fixtureDir('seyfert-commands-reload-');
		await writeFile(join(dir, 'a-first.js'), singleCommand('first'));
		const manyFile = join(dir, 'b-many.js');
		await writeFile(manyFile, commands('v1'));
		await writeFile(join(dir, 'c-last.js'), singleCommand('last'));
		await client.commands.load(dir, client as never);
		const names = () => client.commands.values.map(command => command.name);
		const loaded = names();
		expect([...loaded].sort()).toEqual(['first', 'last', 'v1-first', 'v1-second']);

		await writeFile(manyFile, commands('v2'));
		await expect(client.commands.reloadFiles()).resolves.toMatchObject({ failed: [] });

		const updated = loaded.map(name => name.replace('v1-', 'v2-'));
		expect(names()).toEqual(updated);
		await expect(client.commands.reload('v2-second')).resolves.toMatchObject({ name: 'v2-second' });
		expect(names()).toEqual(updated);

		await writeFile(manyFile, singleCommand('v2-second'));
		await expect(client.commands.reload('v2-first')).resolves.toBeNull();
		expect(names()).toEqual(updated.filter(name => name !== 'v2-first'));
		const previous = client.commands.values.find(command => command.name === 'v2-second') as Command;
		await client.commands.reloadFiles();
		await writeFile(manyFile, singleCommand('renamed'));
		await expect(client.commands.reload(previous)).resolves.toMatchObject({ name: 'renamed' });
	});

	test('keeps the commands of a file that fails or comes back empty, and reports it', async () => {
		const client = createClient();
		const dir = await fixtureDir('seyfert-commands-reload-fail-');
		const broken = join(dir, 'broken.js');
		const emptied = join(dir, 'emptied.js');
		await writeFile(broken, commands('v1'));
		await writeFile(emptied, singleCommand('kept'));
		await client.commands.load(dir, client as never);
		const names = () => client.commands.values.map(command => command.name);
		const loaded = names();

		await writeFile(broken, "throw new Error('syntax went wrong');\n");
		await writeFile(emptied, 'module.exports = {};\n');
		const result = await client.commands.reloadFiles(false);

		expect(result.reloaded).toEqual([]);
		expect(result.failed.map(failure => failure.path).sort()).toEqual([broken, emptied]);
		expect(names()).toEqual(loaded);
		await expect(client.commands.reloadAll()).rejects.toSatisfy(error => SeyfertError.is(error, 'RELOAD_FAILED'));
		await expect(client.commands.reload('kept')).resolves.toBeNull();
		expect(client.commands.values).toHaveLength(3);
	});
});
