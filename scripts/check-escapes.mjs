import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const allowlistPath = 'scripts/escapes-allowlist.json';
const SOURCE_EXT_RE = /\.[cm]?[jt]sx?$/;
const TYPE_CONTRACT_RE = /^tests\/.*-contract\.ts$/;

const HARD_BANNED = {
	tsNocheck: /@ts-nocheck\b/g,
	testOnly: /\b(?:describe|it|test)\.only(?:\.each)?\(/g,
};

const RATCHETED = {
	tsExpectError: /@ts-expect-error\b/g,
	tsIgnore: /@ts-ignore\b/g,
	lintIgnore: /(?:biome|eslint|oxlint|veslint)-(?:ignore|disable)|\/\*\s*(?:eslint|oxlint|biome)\s/g,
	moduleMock: /\b(?:vi\.(?:mock|doMock)|mock\.module)\s*(?:<[^>]*>)?\s*\(/g,
	testModifier: /\.(?:skip|todo|fails)(?:\.each)?\(|\.(?:skipIf|runIf)\(/g,
};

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

const counts = new Map();
const bannedHits = [];

for (const file of files) {
	let text;
	try {
		text = readFileSync(join(root, file), 'utf8');
	} catch {
		continue;
	}

	for (const [kind, pattern] of Object.entries(HARD_BANNED)) {
		const hit = text.match(pattern)?.length ?? 0;
		if (hit > 0) {
			bannedHits.push(`${file} contains ${hit} × ${kind} (prohibited; fix the type or remove .only())`);
		}
	}

	const isContract = TYPE_CONTRACT_RE.test(file);
	const perKind = {};
	for (const [kind, pattern] of Object.entries(RATCHETED)) {
		// Negative type-contract tests intentionally use explained @ts-expect-error assertions.
		if (isContract && kind === 'tsExpectError') continue;
		const hit = text.match(pattern)?.length ?? 0;
		if (hit > 0) perKind[kind] = hit;
	}
	if (Object.keys(perKind).length > 0) counts.set(file, perKind);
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
	const existing = readAllowlist();
	const next = {};

	for (const file of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
		const found = counts.get(file);
		const prev = existing[file];
		const entryCounts = {};
		let increased = false;

		for (const kind of Object.keys(RATCHETED)) {
			const f = found[kind] ?? 0;
			const p = prev?.counts?.[kind] ?? 0;
			if (f > p && !allowIncrease) {
				increased = true;
			}
			const kept = allowIncrease ? f : Math.min(f, p);
			if (kept > 0) entryCounts[kind] = kept;
		}

		if (Object.keys(entryCounts).length > 0) {
			next[file] = {
				counts: entryCounts,
				reason: prev?.reason ?? '',
			};
		} else if (increased) {
			process.stderr.write(
				`✗ ${file} has new escapes; pass --allow-increase to record them (then fill in a non-empty reason)\n`,
			);
			process.exitCode = 1;
		}
	}

	writeFileSync(join(root, allowlistPath), `${JSON.stringify(next, null, '\t')}\n`);
	process.stdout.write(`✓ wrote ${allowlistPath}: ${Object.keys(next).length} files\n`);
	process.exit(process.exitCode ?? 0);
}

const allowlist = readAllowlist();
const problems = [...bannedHits];
const notices = [];

for (const [file, entry] of Object.entries(allowlist)) {
	if (typeof entry?.reason !== 'string' || entry.reason.trim() === '') {
		problems.push(`${allowlistPath}: ${file} has no reason; an escape is accepted only with its invariant or reason`);
	}
	const found = counts.get(file) ?? {};
	for (const [kind, allowed] of Object.entries(entry.counts ?? {})) {
		const actual = found[kind] ?? 0;
		if (actual < allowed) {
			notices.push(
				`${file} reduced ${kind} from ${allowed} to ${actual} (maintainers can run pnpm run conventions:escapes:write to tighten the ceiling)`,
			);
		}
	}
}

for (const [file, found] of counts) {
	const allowedCounts = allowlist[file]?.counts ?? {};
	for (const [kind, actual] of Object.entries(found)) {
		const allowed = allowedCounts[kind] ?? 0;
		if (actual > allowed) {
			problems.push(
				`${file} has ${actual} × ${kind} and ${allowlistPath} allows ${allowed}: fix the type or test instead of silencing it (if unavoidable, record it with a reason in ${allowlistPath})`,
			);
		}
	}
}

for (const notice of notices) {
	process.stdout.write(`ℹ ${notice}\n`);
}

if (problems.length > 0) {
	process.stdout.write(`${problems.map(problem => `✗ ${problem}`).join('\n')}\n`);
	process.exit(1);
}

const total = [...counts.values()].reduce((sum, perKind) => sum + Object.values(perKind).reduce((a, b) => a + b, 0), 0);
process.stdout.write(`✓ escapes: ${total} allowlisted across ${counts.size} files, zero new or banned escapes\n`);
