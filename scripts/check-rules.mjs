import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES as SOURCE_RULES } from './review/checks.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = rel => readFileSync(join(root, rel), 'utf8');

const pkg = JSON.parse(read('package.json'));
const scripts = pkg.scripts ?? {};
const biome = JSON.parse(read('biome.json'));
const veslint = JSON.parse(read('veslint.json'));

const levelOf = setting =>
	Array.isArray(setting) ? setting[0] : typeof setting === 'object' ? setting?.level : setting;

const biomeRuleEnabled = name => {
	const [group, rule] = name.split('/');
	if (!group || !rule) return false;
	const checkRulesObj = rules => {
		const setting = rules?.[group]?.[rule];
		return setting !== undefined && levelOf(setting) !== 'off';
	};
	if (checkRulesObj(biome.linter?.rules)) return true;
	return (biome.overrides ?? []).some(override => checkRulesObj(override.linter?.rules));
};

const veslintRuleEnabled = name => {
	const setting = veslint.rules?.[name];
	return setting !== undefined && levelOf(setting) !== 'off';
};

const lintEnforces = name => biomeRuleEnabled(name) || veslintRuleEnabled(name);

const isExistingFile = rel => {
	if (!rel) return false;
	const full = join(root, rel);
	return existsSync(full) && statSync(full).isFile();
};

const valid = {
	lint: lintEnforces,
	source: name => name in SOURCE_RULES,
	ci: name => name in scripts,
	test: isExistingFile,
	runtime: isExistingFile,
	types: isExistingFile,
	manual: () => true,
};

const missingTarget = {
	ci: 'no such root script in package.json',
	lint: 'rule not enabled in biome.json or veslint.json',
	source: 'no such rule exported in scripts/review/checks.mjs',
	types: 'must point to an existing tsconfig or contract file',
	test: 'must point to an existing test file',
	runtime: 'must point to an existing runtime file',
};

export const parseRulesDoc = rulesDoc =>
	[...rulesDoc.matchAll(/^\|\s*(\d+[a-z]?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*`([^`]+)`\s*\|$/gm)].map(
		([, id, rule, enforcers, scope]) => ({
			id,
			rule,
			scope,
			tags: [...enforcers.matchAll(/`([^`]+)`/g)].map(([, tag]) => tag),
		}),
	);

export const validateRules = rulesDoc => {
	const index = parseRulesDoc(rulesDoc);
	const problems = [];
	const seen = new Set();

	if (index.length === 0) {
		problems.push('RULES.md contains no indexed rules matching `| N | rule | enforcers | `scope` |`');
	}

	for (const rule of index) {
		if (seen.has(rule.id)) {
			problems.push(`rule ${rule.id} is listed more than once in RULES.md`);
		}
		seen.add(rule.id);

		if (
			rule.scope !== 'repo' &&
			(!existsSync(join(root, rule.scope)) || !statSync(join(root, rule.scope)).isDirectory())
		) {
			problems.push(`rule ${rule.id}: scope \`${rule.scope}\` must be \`repo\` or an existing directory`);
		}

		if (rule.tags.length === 0) {
			problems.push(`rule ${rule.id} names no enforcer: use \`manual\` if only review holds it`);
		}

		for (const tag of rule.tags) {
			const colon = tag.indexOf(':');
			const kind = colon === -1 ? tag : tag.slice(0, colon);
			const target = colon === -1 ? '' : tag.slice(colon + 1).trim();
			const check = valid[kind];
			if (!check) {
				problems.push(
					`rule ${rule.id}: unknown enforcer kind "${kind}" (use lint, source, ci, test, runtime, types, or manual)`,
				);
			} else if (!check(target)) {
				const detail = missingTarget[kind] ?? 'no such file';
				problems.push(
					`rule ${rule.id}: enforcer \`${tag}\` points at nothing (${detail}). Fix the tag, or mark the rule \`manual\` if nothing enforces it`,
				);
			}
		}
	}

	return { problems, count: index.length };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const rulesDoc = read('RULES.md');
	const { problems, count } = validateRules(rulesDoc);

	if (problems.length > 0) {
		process.stdout.write(`${problems.map(problem => `✗ ${problem}`).join('\n')}\n`);
		process.exit(1);
	}

	process.stdout.write(`✓ rules: ${count} indexed rules verified against real enforcers\n`);
}
