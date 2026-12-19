import { join } from 'node:path';
import { magicImport, SeyfertError } from '../common';
import type { BaseClientOptions, RuntimeConfig, RuntimeConfigHTTP } from './base';

// The Bun CLI substitutes the generated module path before resolving imports.
declare const __SEYFERT_CONFIG_MODULE__: string | undefined;

/** @internal The build plugin replaces this module with literal imports. */
export function loadConfig(): Promise<{
	config: RuntimeConfig | RuntimeConfigHTTP;
	modules?: BaseClientOptions['modules'];
}> {
	if (typeof __SEYFERT_CONFIG_MODULE__ === 'string') {
		// bun-ignore TS100064 The CLI defines a literal path. Without it this branch is unreachable.
		const bundled: typeof import('./config') = require(__SEYFERT_CONFIG_MODULE__);
		return bundled.loadConfig();
	}
	return loadConfigFile();
}

/** @internal */
export function loadConfigFile(): Promise<{ path: string; config: RuntimeConfig | RuntimeConfigHTTP }> {
	return Promise.any(
		['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'].map(async ext => {
			const path = join(process.cwd(), `seyfert.config${ext}`);
			const imported = await magicImport(path);
			return { path, config: imported.default ?? imported };
		}),
	).catch((e: AggregateError) => {
		const errors = e.errors.map((err: Error) => ({
			error: err,
			message: err.message.replace(/seyfert\.config\.(js|mjs|cjs|ts|mts|cts)/g, 'seyfert.config'),
		}));

		const uniqueError = errors.find(er => errors.filter(err => err.message === er.message).length === 1);
		if (uniqueError) {
			throw new SeyfertError('SEYFERT_CONFIG_LOAD_ERROR', {
				metadata: { detail: uniqueError.message },
				cause: uniqueError.error,
			});
		}
		throw new SeyfertError('NO_SEYFERT_CONFIG', {
			metadata: { detail: 'No seyfert.config file found' },
		});
	});
}
