import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSync } from 'oxc-parser';
import { ADAPTER_STORAGE_METHODS, RULES, warningsIn } from './checks.mjs';

const RULE_CASES = {
	'no-bare-node-builtin': {
		file: 'src/common/sample.ts',
		bad: [
			"import fs from 'fs';",
			"import { join } from 'path';",
			"const cryptoMod = await import('crypto');",
			"const os = require('os');",
		].join('\n'),
		badLines: [1, 2, 3, 4],
		good: [
			"import fs from 'node:fs';",
			"import { join } from 'node:path';",
			"const cryptoMod = await import('node:crypto');",
		].join('\n'),
	},
	'no-extensioned-relative-import': {
		file: 'src/common/sample.ts',
		bad: [
			"import { x } from './foo.ts';",
			"export { y } from '../bar.js';",
			"const dyn = await import('./baz.mjs');",
		].join('\n'),
		badLines: [1, 2, 3],
		good: ["import { x } from './foo';", "export { y } from '../bar';", "const dyn = await import('./baz');"].join(
			'\n',
		),
	},
	'no-raw-fetch': {
		file: 'src/common/shorters/users.ts',
		bad: [
			"import axios from 'axios';",
			"await fetch('https://discord.com/api/v10/users/@me');",
			"await globalThis.fetch('https://discord.com/api/v10/users/@me');",
			'function shadowed(fetch: (u: string) => void) { fetch("/ok"); }',
			'void axios;',
		].join('\n'),
		badLines: [1, 2, 3],
		good: 'function shadowed(fetch: (u: string) => void) { fetch("/ok"); }',
	},
	'no-console': {
		file: 'src/client/client.ts',
		bad: [
			"console.log('hi');",
			"globalThis.console.warn('warn');",
			'function ok(console: { log: (s: string) => void }) { console.log("local"); }',
		].join('\n'),
		badLines: [1, 2],
		good: 'function ok(console: { log: (s: string) => void }) { console.log("local"); }',
	},
	'no-cache-adapter-bypass': {
		file: 'src/commands/handle.ts',
		bad: [
			'client.cache.adapter.get("k");',
			'this.client.cache.adapter.increment("k", "member_count", 1);',
			'this.client.cache.adapter.values("member.g1");',
			'this.client.cache.adapter.removeRelationship("g", "m");',
			'const asyncAdapter = this.client.cache.adapter.isAsync;',
			'await this.cache.adapter.start();',
		].join('\n'),
		badLines: [1, 2, 3, 4],
		good: [
			'const asyncAdapter = this.client.cache.adapter.isAsync;',
			'await this.cache.adapter.start();',
			'this.options.adapter.postMessage(1, body);',
		].join('\n'),
	},
	'no-cache-mutation-in-hooks': {
		file: 'src/events/hooks/guild.ts',
		bad: [
			'await self.cache.guilds?.get(data.id);',
			'await self.cache.guilds?.set(data.id, data);',
			'await self.cache.members?.setIfNI(id, data);',
			'await self.cache.members?.removeIfNI(id);',
			'await self.cache.guilds?.incrementMemberCount(id, 1);',
			'await self.cache.onPacket(packet);',
		].join('\n'),
		badLines: [2, 3, 4, 5, 6],
		good: 'await self.cache.guilds?.get(data.id);',
	},
	'no-builders-importing-components': {
		file: 'src/builders/Button.ts',
		bad: [
			"import { ButtonComponent } from '../components/ButtonComponent';",
			"const mod = await import('../components/ButtonComponent');",
		].join('\n'),
		badLines: [1, 2],
		good: "import { BaseBuilder } from './Base';",
	},
	'no-types-importing-runtime': {
		file: 'src/types/rest/channel.ts',
		bad: [
			"import { Client } from '../../client';",
			"import type { Message } from '../../structures';",
			"const x = await import('../../common');",
		].join('\n'),
		badLines: [1, 2, 3],
		good: [
			"import type { APIUser } from '../payloads';",
			"import type { OmitInsert } from '../../common';",
			"import { type DeepPartial } from '../../common';",
		].join('\n'),
	},
	'no-chained-type-assertion': {
		file: 'src/common/sample.ts',
		bad: ['const a = value as unknown as number;', 'const b = (value as any) as string;'].join('\n'),
		badLines: [1, 2],
		good: 'const c = value as number;',
	},
	'no-unexplained-ts-suppression': {
		file: 'src/common/sample.ts',
		bad: ['// @ts-expect-error', '// @ts-ignore'].join('\n'),
		badLines: [1, 2],
		good: '// @ts-expect-error Generic method tuple is validated at runtime.',
	},
};

test('every registered rule in RULES has table-driven positive and negative coverage', () => {
	assert.deepEqual(Object.keys(RULE_CASES).sort(), Object.keys(RULES).sort());

	for (const [rule, { file, bad, badLines, good }] of Object.entries(RULE_CASES)) {
		const actualBad = warningsIn(file, bad).filter(w => w.rule === rule);
		assert.deepEqual(
			actualBad.map(w => w.start),
			badLines,
			`${rule}: bad sample lines mismatch`,
		);
		const actualGood = warningsIn(file, good).filter(w => w.rule === rule);
		assert.deepEqual(actualGood, [], `${rule}: good sample produced unexpected warnings`);
	}
});

test('scoped allowlists keep legitimate owners clean (api, Attachment, logger, cache)', () => {
	assert.deepEqual(warningsIn('src/api/api.ts', "await fetch('https://discord.com');"), []);
	assert.deepEqual(warningsIn('src/builders/Attachment.ts', "await fetch('https://cdn.example.com/a.png');"), []);
	assert.deepEqual(warningsIn('src/common/it/logger.ts', "console.log('ok');"), []);
	assert.deepEqual(warningsIn('src/cache/resources/users.ts', 'this.client.cache.adapter.get("k");'), []);
	assert.deepEqual(warningsIn('src/cache/index.ts', 'await this.cache.guilds?.set(id, data);'), []);
});

test('ADAPTER_STORAGE_METHODS covers every storage method on the Adapter interface', () => {
	const typesFile = new URL('../../src/cache/adapters/types.ts', import.meta.url);
	const source = readFileSync(typesFile, 'utf8');
	const parsed = parseSync('src/cache/adapters/types.ts', source, { sourceType: 'module' });

	const adapterDecl = parsed.program.body
		.map(stmt => (stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt))
		.find(decl => decl?.type === 'TSInterfaceDeclaration' && decl.id?.name === 'Adapter');
	assert.ok(adapterDecl, 'Adapter interface not found in src/cache/adapters/types.ts');

	const lifecycleMethods = new Set(['start']);
	const adapterMethods = new Set();
	for (const member of adapterDecl.body.body) {
		if (member.type === 'TSMethodSignature' && member.key?.type === 'Identifier') {
			if (!lifecycleMethods.has(member.key.name)) adapterMethods.add(member.key.name);
		}
	}

	const missing = [...adapterMethods].filter(name => !ADAPTER_STORAGE_METHODS.has(name));
	assert.deepEqual(missing, [], `Adapter methods missing from ADAPTER_STORAGE_METHODS: ${missing.join(', ')}`);
});
