import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

const root = fileURLToPath(new URL('..', import.meta.url));
const snapshotPath = 'scripts/public-api.json';
const entryDts = join(root, 'lib', 'index.d.ts');
const entryJs = join(root, 'lib', 'index.js');

if (!existsSync(entryDts) || !existsSync(entryJs)) {
	process.stderr.write('✗ lib/ build not found; run `pnpm run build` before `pnpm run conventions:public-api`\n');
	process.exit(1);
}

const resolveDts = (fromFile, specifier) => {
	const base = resolve(dirname(fromFile), specifier);
	for (const candidate of [`${base}.d.ts`, join(base, 'index.d.ts')]) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
};

const collectDtsExports = (file, visited = new Set()) => {
	if (visited.has(file)) return new Set();
	visited.add(file);

	const text = readFileSync(file, 'utf8');
	const parsed = parseSync(file, text, { sourceType: 'module' });
	const names = new Set();

	const addPattern = pattern => {
		if (!pattern) return;
		if (pattern.type === 'Identifier') names.add(pattern.name);
		else if (pattern.type === 'ObjectPattern') {
			for (const prop of pattern.properties) addPattern(prop.value ?? prop.argument);
		} else if (pattern.type === 'ArrayPattern') {
			for (const elem of pattern.elements) addPattern(elem);
		}
	};

	for (const stmt of parsed.program.body) {
		if (stmt.type === 'ExportAllDeclaration') {
			if (stmt.exported?.name) {
				names.add(stmt.exported.name);
			} else if (stmt.source?.value?.startsWith('.')) {
				const target = resolveDts(file, stmt.source.value);
				if (target) {
					for (const name of collectDtsExports(target, visited)) names.add(name);
				}
			}
			continue;
		}
		if (stmt.type === 'ExportNamedDeclaration') {
			for (const spec of stmt.specifiers ?? []) {
				const exported = spec.exported?.name ?? spec.exported?.value;
				if (exported) names.add(exported);
			}
			const decl = stmt.declaration;
			if (!decl) continue;
			if (decl.type === 'VariableDeclaration') {
				for (const d of decl.declarations) addPattern(d.id);
			} else if (decl.id?.name) {
				names.add(decl.id.name);
			}
		}
	}

	return names;
};

const require = createRequire(import.meta.url);
const runtimeMod = require(entryJs);
const current = {
	runtime: Object.keys(runtimeMod).sort((a, b) => a.localeCompare(b)),
	declarations: [...collectDtsExports(entryDts)].sort((a, b) => a.localeCompare(b)),
};

if (process.argv.includes('--write')) {
	writeFileSync(join(root, snapshotPath), `${JSON.stringify(current, null, '\t')}\n`);
	process.stdout.write(
		`✓ wrote ${snapshotPath}: ${current.runtime.length} runtime exports, ${current.declarations.length} declaration exports\n`,
	);
	process.exit(0);
}

const baseline = JSON.parse(readFileSync(join(root, snapshotPath), 'utf8'));
const problems = [];

for (const kind of ['runtime', 'declarations']) {
	const prevSet = new Set(baseline[kind] ?? []);
	const currSet = new Set(current[kind]);
	const removed = [...prevSet].filter(name => !currSet.has(name));
	const added = [...currSet].filter(name => !prevSet.has(name));

	if (removed.length > 0) {
		problems.push(
			`✗ public API (${kind}) removed ${removed.length} export(s): ${removed.join(', ')}. Removing or renaming a root export is a breaking change; restore it or intentionally update ${snapshotPath} with a breaking changeset.`,
		);
	}
	if (added.length > 0) {
		problems.push(
			`✗ public API (${kind}) added ${added.length} export(s): ${added.join(', ')}. If this public API addition is intentional, run pnpm run conventions:public-api:write and include ${snapshotPath} in the PR.`,
		);
	}
}

if (problems.length > 0) {
	process.stdout.write(`${problems.join('\n')}\n`);
	process.exit(1);
}

process.stdout.write(
	`✓ public-api: ${current.runtime.length} runtime exports and ${current.declarations.length} declaration exports match snapshot\n`,
);
