import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const allowlistPath = 'scripts/dts-allowlist.json';
const tscBin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
const PROJECTS = ['tests/plugin-authoring-tsconfig.json', 'tests/exact-optional-tsconfig.json'];
const DIAG_RE = /^(.+?)\(\d+,\d+\): error (TS\d+):/;

if (!existsSync(join(root, 'lib', 'index.d.ts'))) {
	process.stderr.write('✗ lib/index.d.ts not found; run `pnpm run build` before `pnpm run conventions:dts`\n');
	process.exit(1);
}

const counts = new Map();

for (const project of PROJECTS) {
	let output = '';
	try {
		output = execFileSync(tscBin, ['--noEmit', '--skipLibCheck', 'false', '--pretty', 'false', '--project', project], {
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		});
	} catch (error) {
		output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
	}

	for (const line of output.split(/\r?\n/)) {
		const match = DIAG_RE.exec(line.trim());
		if (!match) continue;
		const file = match[1].replaceAll('\\', '/').replace(/^\.\//, '');
		const code = match[2];
		const key = `${project} ${file} ${code}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
}

const readAllowlist = () => {
	try {
		return JSON.parse(readFileSync(join(root, allowlistPath), 'utf8'));
	} catch {
		return {};
	}
};

if (process.argv.includes('--write')) {
	const allowIncrease = process.argv.includes('--allow-increase');
	const prev = readAllowlist();
	const next = {};
	for (const key of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
		const f = counts.get(key);
		const p = prev[key] ?? 0;
		const kept = allowIncrease ? f : Math.min(f, p);
		if (kept > 0) next[key] = kept;
	}
	writeFileSync(join(root, allowlistPath), `${JSON.stringify(next, null, '\t')}\n`);
	process.stdout.write(`✓ wrote ${allowlistPath}: ${Object.keys(next).length} baseline emitted .d.ts signatures\n`);
	process.exit(0);
}

const allowlist = readAllowlist();
const problems = [];
const notices = [];
const keys = new Set([...Object.keys(allowlist), ...counts.keys()]);

for (const key of [...keys].sort((a, b) => a.localeCompare(b))) {
	const actual = counts.get(key) ?? 0;
	const allowed = allowlist[key] ?? 0;
	if (actual > allowed) {
		problems.push(
			`✗ skipLibCheck:false diagnostic regression: ${key} (${actual} found, baseline allows ${allowed}). Fix the emitted declaration (check @internal stripping, variance, or optionality).`,
		);
	} else if (actual < allowed) {
		notices.push(
			`ℹ ${key} improved from ${allowed} to ${actual} (maintainers can run pnpm run conventions:dts:write to tighten the baseline)`,
		);
	}
}

for (const notice of notices) {
	process.stdout.write(`${notice}\n`);
}

if (problems.length > 0) {
	process.stdout.write(`${problems.join('\n')}\n`);
	process.exit(1);
}

const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
process.stdout.write(
	`✓ dts (skipLibCheck:false): zero new emitted declaration errors (${total} pre-existing baseline)\n`,
);
