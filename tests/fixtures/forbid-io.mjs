import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import workerThreads from 'node:worker_threads';

const forbid = label => () => {
	throw new Error(`Forbidden runtime I/O during serverless HttpClient boot: ${label}`);
};

// Keep readFileSync/statSync available only for Node's CJS module loader; callers lock them down after require().
for (const method of [
	'writeFileSync',
	'readdirSync',
	'mkdirSync',
	'openSync',
	'createReadStream',
	'createWriteStream',
	'watch',
]) {
	fs[method] = forbid(`fs.${method}`);
}

for (const method of ['readFile', 'writeFile', 'readdir', 'stat', 'mkdir', 'open']) {
	fsPromises[method] = forbid(`fs.promises.${method}`);
}

workerThreads.Worker = class ForbiddenWorker {
	constructor() {
		throw new Error('Forbidden runtime I/O during serverless HttpClient boot: worker_threads.Worker');
	}
};

process.cwd = forbid('process.cwd');
