import { realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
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
				return {
					loader: 'js',
					contents,
				};
			});
		},
	};
}

// Paths become JavaScript source. Escape each non-path character as a UTF-16 code unit.
function pathLiteral(path: string) {
	const escaped = path.replace(/[^a-zA-Z0-9_./:-]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
	return `"${escaped}"`;
}

// Runtime filters can opt into additional module formats. Never import declarations.
function isModuleFile(path: string) {
	return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) && !/\.d\.[cm]?ts$/.test(path);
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
		const files = await getHandlerFiles(
			dir,
			file => isModuleFile(file) || (kind === 'langs' && file.endsWith('.json')),
		);
		const imports = files.map(file => {
			const key = relative(process.cwd(), file).split(sep).join('/');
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
