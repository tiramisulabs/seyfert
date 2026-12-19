import { build } from 'esbuild';
import { seyfertBuildPlugin } from 'seyfert';

await build({
	entryPoints: ['./index.mts'],
	platform: 'node',
	bundle: true,
	preserveSymlinks: true,
	outfile: '../bot.cjs',
	plugins: [seyfertBuildPlugin()],
	logOverride: { 'require-resolve-not-external': 'error' },
});
