import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { validateRules } from '../check-rules.mjs';

test('validateRules passes on the repository RULES.md (including Biome-padded Markdown tables)', () => {
	const doc = readFileSync(new URL('../../RULES.md', import.meta.url), 'utf8');
	const result = validateRules(doc);
	assert.deepEqual(result.problems, []);
	assert.ok(result.count >= 20);
});

test('validateRules rejects duplicate IDs, unknown enforcers, empty targets, directories-as-files, and broken targets', () => {
	const bad = [
		'| # | Rule | Enforcers | Scope |',
		'| --- | --- | --- | --- |',
		'| 1 | First | `source:does-not-exist` `test:` `types:` `runtime:src` | `src` |',
		'| 1 | Duplicate | `lint:nonexistent/rule` `ci:no-such-script` `test:tests/missing.ts` `bogus:foo` | `missing-dir` |',
		'| 2 | Manual rule | `manual: human check` | `repo` |',
	].join('\n');

	const { problems } = validateRules(bad);
	assert.equal(problems.length, 10);
	assert.ok(problems.some(p => p.includes('does-not-exist')));
	assert.ok(problems.some(p => p.includes('`test:`')));
	assert.ok(problems.some(p => p.includes('`types:`')));
	assert.ok(problems.some(p => p.includes('`runtime:src`')));
	assert.ok(problems.some(p => p.includes('listed more than once')));
	assert.ok(problems.some(p => p.includes('missing-dir')));
	assert.ok(problems.some(p => p.includes('nonexistent/rule')));
	assert.ok(problems.some(p => p.includes('no-such-script')));
	assert.ok(problems.some(p => p.includes('tests/missing.ts')));
	assert.ok(problems.some(p => p.includes('unknown enforcer kind "bogus"')));
});
