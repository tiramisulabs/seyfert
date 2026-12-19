import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const root = join(__dirname, '..');
const preload = join(root, 'tests', 'fixtures', 'forbid-io.mjs');
const libEntry = join(root, 'lib', 'index.js');

describe('serverless HttpClient boot', () => {
	test('imports Seyfert and constructs HttpClient without filesystem, worker, or process.cwd I/O', () => {
		const output = execFileSync(
			'node',
			[
				'--import',
				preload,
				'-e',
				[
					`const { HttpClient } = require(${JSON.stringify(libEntry)});`,
					"const fs = require('node:fs');",
					"fs.readFileSync = () => { throw new Error('Forbidden runtime I/O: fs.readFileSync'); };",
					"fs.statSync = () => { throw new Error('Forbidden runtime I/O: fs.statSync'); };",
					'const client = new HttpClient({ getRC: () => ({ locations: { base: "dist", output: "dist" }, token: "test-token" }) });',
					'console.log(JSON.stringify({ ok: client instanceof HttpClient }));',
				].join(' '),
			],
			{ cwd: root, encoding: 'utf8' },
		).trim();

		expect(JSON.parse(output)).toEqual({ ok: true });
	});
});
