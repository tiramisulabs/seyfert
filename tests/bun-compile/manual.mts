import assert from 'node:assert/strict';
import { HttpClient } from 'seyfert';

const client = new HttpClient({
	getRC: () => ({ token: 'test', locations: { base: 'src' }, applicationId: '123', publicKey: 'test' }),
	modules: { commands: import.meta.glob('./src/actions/*.ts') },
});
await client.start();
assert.equal(client.commands.values[0]?.name, 'ping');
