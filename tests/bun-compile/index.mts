import assert from 'node:assert/strict';
import { HttpClient } from 'seyfert';

const client = new HttpClient();
await client.start();
assert.equal((await client.getRC()).token, 'runtime');
assert.equal(client.langs.getKey('en', 'hello'), 'hello');
assert.deepEqual(
	client.commands.values.map(command => command.name),
	['ping'],
);
