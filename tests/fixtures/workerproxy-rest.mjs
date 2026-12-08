import { parentPort } from 'node:worker_threads';
import apiModule from '../../lib/api/api.js';
import workerClientModule from '../../lib/client/workerclient.js';

const { ApiHandler } = apiModule;
const { WorkerClient } = workerClientModule;

// Runs as a worker thread or a forked child; either way REST requests go through the manager.
const rest = new ApiHandler({ token: 'header.payload.signature', workerProxy: true });
rest.workerData = { workerId: 0 };
const client = new WorkerClient();
client.setServices({ rest });
(parentPort ?? process).on('message', message => {
	if (message.type === 'API_RESPONSE') void client.handleManagerMessages(message);
});

const bytes = new Uint8Array([1, 2, 3]);
const arrayBuffer = new Uint8Array([4, 5, 6]).buffer;
// A file can be a small view of a much larger buffer.
const view = Buffer.from([0, 0, 10, 11, 0]).subarray(2, 4);
const upload = await rest
	.request('POST', '/channels/1/messages', {
		body: { content: 'files' },
		files: [
			{ filename: 'buffer.bin', data: Buffer.from([7, 8, 9]) },
			{ filename: 'uint8array.bin', data: bytes },
			{ filename: 'arraybuffer.bin', data: arrayBuffer },
			{ filename: 'view.bin', data: view },
		],
	})
	.then(
		value => ({ value }),
		error => ({ error: error.message }),
	);
const failure = await rest.request('GET', '/channels/1/messages/2').then(
	value => ({ value }),
	error => ({ name: error.name, code: error.code, status: error.metadata?.status }),
);
const result = {
	type: 'FIXTURE_RESULT',
	upload,
	failure,
	// The caller's buffers must still be usable after the request.
	callerData: { arrayBufferLength: arrayBuffer.byteLength, bytes: [...bytes], view: [...view] },
};
if (parentPort) parentPort.postMessage(result);
else process.send(result);
