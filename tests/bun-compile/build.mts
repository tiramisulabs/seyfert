import { seyfertBuildPlugin } from 'seyfert';

await Bun.build({
	entrypoints: ['./index.mts'],
	compile: { outfile: process.argv[2] },
	plugins: [seyfertBuildPlugin()],
});
