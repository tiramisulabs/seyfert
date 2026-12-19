import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const checks = [
	'scripts/check-rules.mjs',
	'scripts/check-escapes.mjs',
	'scripts/check-source.mjs',
	'scripts/check-knip.mjs',
];

let failed = false;
for (const script of checks) {
	try {
		execFileSync(process.execPath, [join(root, script)], {
			cwd: root,
			stdio: 'inherit',
		});
	} catch {
		failed = true;
	}
}

if (failed) process.exit(1);
