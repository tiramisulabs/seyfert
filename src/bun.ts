#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfigModule } from './client/build';

function runBun(args: string[]) {
	const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
	if (result.error) throw result.error;
	return result.status ?? 1;
}

async function main() {
	const [command, ...args] = process.argv.slice(2);
	if (command !== 'compile' && command !== 'build') {
		process.stderr.write('Usage: seyfert <compile|build> [Bun arguments]\n');
		return command === '--help' || command === '-h' ? 0 : 1;
	}

	// Older Bun versions treat "compile" as a package script even with --no-script.
	const [major, minor] = process.versions.bun!.split('.').map(Number);
	if (command === 'compile' && (major < 1 || (major === 1 && minor < 5))) {
		process.stderr.write(
			'bun compile requires Bun 1.5+. Use bun seyfert build --compile ./src/index.ts --outfile bot instead.\n',
		);
		return 1;
	}

	const cli = command === 'compile' ? [command, '--no-script'] : [command];
	if (args.includes('--help') || args.includes('-h')) return runBun([...cli, ...args]);

	const contents = await buildConfigModule();
	const dir = mkdtempSync(join(tmpdir(), 'seyfert-'));
	try {
		// In .mjs Bun wraps tsc's CommonJS exports in a second default export.
		const path = join(dir, 'config.cjs');
		writeFileSync(path, contents);
		return runBun([...cli, '--define', `__SEYFERT_CONFIG_MODULE__=${JSON.stringify(path)}`, ...args]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

void main().then(
	code => {
		process.exitCode = code;
	},
	(error: unknown) => {
		process.stderr.write(`seyfert: ${error instanceof Error ? error.message : String(error)}\n`);
		process.exitCode = 1;
	},
);
