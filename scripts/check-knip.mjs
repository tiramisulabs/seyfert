import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const allowlistPath = 'scripts/knip-allowlist.json';
const knipBin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'knip.cmd' : 'knip');

// Explicitly whitelist real diagnostic categories (excludes CODEOWNERS `owners` metadata and public library `types`).
const CHECKED_KINDS = ['dependencies', 'devDependencies', 'unlisted', 'unresolved', 'exports', 'binaries'];

let rawOutput = '';
try {
	rawOutput = execFileSync(knipBin, ['--reporter', 'json', '--no-progress'], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 1 << 26,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
} catch (error) {
	if (typeof error.stdout === 'string' && error.stdout.trim().startsWith('{')) {
		rawOutput = error.stdout;
	} else {
		throw error;
	}
}

const report = JSON.parse(rawOutput);
const entries = new Set();

for (const file of report.files ?? []) {
	entries.add(`file ${file.replaceAll('\\', '/')}`);
}

for (const issue of report.issues ?? []) {
	const file = issue.file?.replaceAll('\\', '/');
	for (const kind of CHECKED_KINDS) {
		const items = issue[kind];
		if (!Array.isArray(items)) continue;
		for (const item of items) {
			if (Array.isArray(item)) {
				for (const nested of item) {
					if (nested?.name) entries.add(`${kind} ${file} ${nested.name}`);
				}
			} else if (item?.name) {
				entries.add(`${kind} ${file} ${item.name}`);
			}
		}
	}
}

const found = [...entries].sort((a, b) => a.localeCompare(b));

const readAllowlist = () => {
	try {
		return JSON.parse(readFileSync(join(root, allowlistPath), 'utf8'));
	} catch {
		return [];
	}
};

if (process.argv.includes('--write')) {
	const allowIncrease = process.argv.includes('--allow-increase');
	const prev = new Set(readAllowlist());
	const next = allowIncrease ? found : found.filter(entry => prev.has(entry));
	writeFileSync(join(root, allowlistPath), `${JSON.stringify(next, null, '\t')}\n`);
	process.stdout.write(`✓ wrote ${allowlistPath}: ${next.length} allowlisted knip entries\n`);
	process.exit(0);
}

const allowed = new Set(readAllowlist());
const problems = [];
const notices = [];

for (const entry of found) {
	if (!allowed.has(entry)) {
		problems.push(
			`✗ knip: ${entry} — unused file, export, or dependency; remove it, export it through src/index.ts if intentionally public, or justify it in ${allowlistPath}`,
		);
	}
}
for (const entry of allowed) {
	if (!entries.has(entry)) {
		notices.push(
			`ℹ ${entry} is no longer reported by knip (maintainers can run pnpm run conventions:knip:write to tighten the ceiling)`,
		);
	}
}

for (const notice of notices) {
	process.stdout.write(`${notice}\n`);
}

if (problems.length > 0) {
	process.stdout.write(`${problems.join('\n')}\n`);
	process.exitCode = 1;
} else {
	process.stdout.write(`✓ knip: ${found.length} baseline entries, zero new dead files/exports/dependencies\n`);
}
