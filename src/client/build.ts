import { realpathSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { getHandlerFiles } from '../common/it/utils';
import type { RuntimeConfig } from './base';
import { loadConfigFile } from './config';

/** Build-time hooks used by the Seyfert plugin. */
export interface SeyfertBuildPlugin {
	name: string;
	setup(build: {
		onLoad(
			options: { filter: RegExp; namespace: 'file' },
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
			const target = realpathSync(join(__dirname, 'config.js'));
			build.onLoad({ filter: /[\\/]client[\\/]config\.js$/, namespace: 'file' }, args => {
				if (realpathSync(args.path) !== target) return;
				return { loader: 'js', contents };
			});
		},
	};
}

function pathLiteral(path: string) {
	return JSON.stringify(path).replaceAll('<', '\\u003c');
}

// Include formats that custom runtime filters can opt into.
const moduleExtensions = new Set(['.js', '.ts', '.mjs', '.mts', '.cjs', '.cts', '.jsx', '.tsx']);

function isModuleFile(path: string) {
	return moduleExtensions.has(extname(path)) && !/\.d\.[cm]?ts$/.test(path);
}

/** @internal Shared by the build plugin and the Bun CLI. */
export async function buildConfigModule() {
	const { path, config } = await loadConfigFile();
	const locations: RuntimeConfig['locations'] = config.locations;
	const root = process.cwd();
	const modules: string[] = [];
	for (const kind of ['commands', 'components', 'events', 'langs'] as const) {
		const location = locations[kind];
		if (location === undefined) continue;
		const dir = join(root, locations.base, location);
		const files = await getHandlerFiles(
			dir,
			file => isModuleFile(file) || (kind === 'langs' && file.endsWith('.json')),
		);
		const imports = files.map(file => {
			const key = relative(root, file).replaceAll(sep, '/');
			return `${pathLiteral(key)}: () => import(${pathLiteral(file)})`;
		});
		modules.push(`${kind}: { ${imports.join(',')} }`);
	}

	return `
		exports.loadConfig = async function loadConfig() {
			const imported = await import(${pathLiteral(path)});
			return { config: imported.default ?? imported, modules: { ${modules.join(',')} } };
		}
	`;
}
