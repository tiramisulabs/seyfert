import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { warningsIn } from './review/checks.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourceAllowlistPath = 'scripts/source-allowlist.json';
const RATCHETED_RULES = new Set(['no-chained-type-assertion', 'no-unexplained-ts-suppression']);
const SOURCE_EXT_RE = /\.[cm]?[jt]sx?$/;

const trackedLib = execFileSync('git', ['ls-files', '--', 'lib'], {
	cwd: root,
	encoding: 'utf8',
}).trim();

const files = execFileSync(
	'git',
	['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src', 'tests'],
	{
		cwd: root,
		encoding: 'utf8',
	},
)
	.split('\0')
	.filter(file => file && SOURCE_EXT_RE.test(file) && !file.endsWith('.d.ts'));

const ratchetedCounts = {};
const problems = [];

if (trackedLib) {
	problems.push('✗ generated lib/ files are tracked in git; never commit lib/ (git rm -r --cached lib)');
}

for (const file of files) {
	let text;
	try {
		text = readFileSync(join(root, file), 'utf8');
	} catch {
		continue;
	}

	for (const warning of warningsIn(file, text)) {
		if (RATCHETED_RULES.has(warning.rule)) {
			ratchetedCounts[file] ??= {};
			ratchetedCounts[file][warning.rule] = (ratchetedCounts[file][warning.rule] ?? 0) + 1;
		} else {
			problems.push(`✗ ${file}:${warning.start}: ${warning.rule}: ${warning.message}`);
		}
	}
}

const readAllowlist = () => {
	try {
		return JSON.parse(readFileSync(join(root, sourceAllowlistPath), 'utf8'));
	} catch {
		return {};
	}
};

if (process.argv.includes('--write-source') || process.argv.includes('--write')) {
	const allowIncrease = process.argv.includes('--allow-increase');
	const prev = readAllowlist();
	const sortedSource = {};
	for (const file of Object.keys(ratchetedCounts).sort((a, b) => a.localeCompare(b))) {
		const entry = {};
		for (const rule of [...RATCHETED_RULES].sort()) {
			const f = ratchetedCounts[file][rule] ?? 0;
			const p = prev[file]?.[rule] ?? 0;
			const kept = allowIncrease ? f : Math.min(f, p);
			if (kept > 0) entry[rule] = kept;
		}
		if (Object.keys(entry).length > 0) sortedSource[file] = entry;
	}
	writeFileSync(join(root, sourceAllowlistPath), `${JSON.stringify(sortedSource, null, '\t')}\n`);
	process.stdout.write(`✓ wrote ${sourceAllowlistPath}: ${Object.keys(sortedSource).length} files\n`);
	process.exit(0);
}

const sourceCeilings = readAllowlist();
const notices = [];
const ratchetedFiles = new Set([...Object.keys(sourceCeilings), ...Object.keys(ratchetedCounts)]);

for (const file of [...ratchetedFiles].sort((a, b) => a.localeCompare(b))) {
	for (const rule of RATCHETED_RULES) {
		const found = ratchetedCounts[file]?.[rule] ?? 0;
		const allowed = sourceCeilings[file]?.[rule] ?? 0;
		if (found === allowed) continue;
		if (found < allowed) {
			notices.push(
				`ℹ ${file} reduced ${rule} from ${allowed} to ${found} (maintainers can run pnpm run conventions:source:write to tighten the ceiling)`,
			);
			continue;
		}
		const advice =
			rule === 'no-chained-type-assertion'
				? 'avoid chaining `as unknown as` / `as any as`; fix or narrow the type instead'
				: 'add an explanation after @ts-expect-error (or fix the type instead of suppressing)';
		problems.push(`✗ ${file} has ${found} × ${rule} and ${sourceAllowlistPath} allows ${allowed}: ${advice}`);
	}
}

for (const notice of notices) {
	process.stdout.write(`${notice}\n`);
}

if (problems.length > 0) {
	process.stdout.write(`${problems.join('\n')}\n`);
	process.exitCode = 1;
} else {
	process.stdout.write(
		`✓ source: all AST boundaries, chained casts, and suppressions clean across ${files.length} files\n`,
	);
}
