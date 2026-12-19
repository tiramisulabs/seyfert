import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tscBin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');

if (!existsSync(join(root, 'lib', 'index.js')) || !existsSync(join(root, 'lib', 'index.d.ts'))) {
	process.stderr.write('✗ lib/ build not found; run `pnpm run build` before `pnpm run test:pack`\n');
	process.exit(1);
}

const temp = mkdtempSync(join(tmpdir(), 'seyfert-pack-'));

try {
	const packOut = execFileSync('npm', ['pack', '--pack-destination', temp, '--json'], {
		cwd: root,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	const [{ filename }] = JSON.parse(packOut);
	const tarball = join(temp, filename);
	const consumer = join(temp, 'consumer');
	const pkgDir = join(consumer, 'node_modules', 'seyfert');
	mkdirSync(pkgDir, { recursive: true });

	execFileSync('tar', ['-xzf', tarball, '--strip-components=1', '-C', pkgDir], {
		stdio: ['ignore', 'pipe', 'pipe'],
	});

	if (!existsSync(join(pkgDir, 'lib', 'index.js')) || !existsSync(join(pkgDir, 'lib', 'index.d.ts'))) {
		throw new Error('Packed tarball is missing lib/index.js or lib/index.d.ts');
	}

	writeFileSync(
		join(consumer, 'package.json'),
		JSON.stringify({ name: 'seyfert-consumer-smoke', private: true, version: '0.0.0' }, null, '\t'),
	);

	// 1. CJS require('seyfert')
	execFileSync(
		'node',
		[
			'-e',
			"const s = require('seyfert'); if (typeof s.Client !== 'function' || typeof s.HttpClient !== 'function' || typeof s.createPlugin !== 'function') throw new Error('missing CJS root exports');",
		],
		{ cwd: consumer, stdio: ['ignore', 'pipe', 'pipe'] },
	);

	// 2. ESM import('seyfert')
	execFileSync(
		'node',
		[
			'--input-type=module',
			'-e',
			"import { Client, HttpClient, createPlugin } from 'seyfert'; if (typeof Client !== 'function' || typeof HttpClient !== 'function' || typeof createPlugin !== 'function') throw new Error('missing ESM root exports');",
		],
		{ cwd: consumer, stdio: ['ignore', 'pipe', 'pipe'] },
	);

	// 3. Consumer TypeScript compilation without any tsconfig `paths` alias
	writeFileSync(
		join(consumer, 'tsconfig.json'),
		JSON.stringify(
			{
				compilerOptions: {
					target: 'ESNext',
					module: 'CommonJS',
					moduleResolution: 'bundler',
					strict: true,
					skipLibCheck: true,
					noEmit: true,
					typeRoots: [join(root, 'node_modules', '@types')],
					types: ['node'],
				},
				files: ['./consumer.ts'],
			},
			null,
			'\t',
		),
	);
	writeFileSync(
		join(consumer, 'consumer.ts'),
		[
			"import { Client, HttpClient, createPlugin, definePlugins, type CommandContext, type ParseClient } from 'seyfert';",
			"const demo = createPlugin({ name: 'demo', client: { tag: () => 'ok' as const } });",
			'const plugins = definePlugins(demo);',
			"declare module 'seyfert' {",
			'	interface SeyfertRegistry {',
			'		client: ParseClient<Client<true>>;',
			'		plugins: typeof plugins;',
			'	}',
			'}',
			'const http = new HttpClient();',
			'declare const ctx: CommandContext;',
			"const tag: 'ok' = ctx.client.tag;",
			'void http;',
			'void tag;',
		].join('\n'),
	);

	execFileSync(tscBin, ['--noEmit', '--project', join(consumer, 'tsconfig.json')], {
		cwd: consumer,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});

	process.stdout.write(`✓ pack: ${filename} verified for CJS, ESM, and consumer TypeScript compilation\n`);
} finally {
	rmSync(temp, { recursive: true, force: true });
}
