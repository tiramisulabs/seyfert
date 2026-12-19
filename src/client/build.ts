import { join, relative, sep } from 'node:path';
import { getHandlerFiles, isHandlerFile, isLangFile } from '../common/it/utils';
import type { RuntimeConfig } from './base';
import { loadConfigFile } from './config';

/** Build-time hooks used by the Seyfert plugin. */
export interface SeyfertBuildPlugin {
	name: string;
	setup(build: {
		onLoad(
			options: { filter: RegExp },
			callback: (args: { path: string }) => { contents: string; loader: 'js' } | undefined,
		): void;
	}): Promise<void>;
}

/** Includes the project's config and handler modules in a Bun build, including standalone executables. */
export function seyfertBuildPlugin(): SeyfertBuildPlugin {
	return {
		name: 'seyfert',
		async setup(build) {
			const contents = await buildConfigModule();
			const target = require.resolve('./config');
			build.onLoad({ filter: /[\\/]config\.js$/ }, args => {
				if (args.path !== target) return;
				return {
					loader: 'js',
					contents,
				};
			});
		},
	};
}

/** @internal Shared by the build plugin and the Bun CLI. */
export async function buildConfigModule() {
	const { path, config } = await loadConfigFile();
	const locations: RuntimeConfig['locations'] = config.locations;
	const modules: string[] = [];
	for (const kind of ['commands', 'components', 'events', 'langs'] as const) {
		const location = locations[kind];
		if (location === undefined) continue;
		const dir = join(process.cwd(), locations.base, location);
		const files = await getHandlerFiles(dir, kind === 'langs' ? isLangFile : isHandlerFile);
		const imports = files.map(file => {
			const key = relative(process.cwd(), file).split(sep).join('/');
			return `${JSON.stringify(key)}: () => import(${JSON.stringify(file)})`;
		});
		modules.push(`${kind}: { ${imports.join(',')} }`);
	}

	return `
		export async function loadConfig() {
			const imported = await import(${JSON.stringify(path)});
			return { config: imported.default ?? imported, modules: { ${modules.join(',')} } };
		}
	`;
}
