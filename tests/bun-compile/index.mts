import assert from 'node:assert/strict';
import { HttpClient } from 'seyfert';

async function main() {
	const client = new HttpClient();
	const filter = client.commands.filter;
	client.commands.filter = path => filter(path) || path.endsWith('.mts');
	await client.start();
	assert.equal((await client.getRC()).token, 'runtime');
	assert.equal(client.langs.getKey('en', 'hello'), 'hello');
	assert.deepEqual(client.commands.values.map(command => command.toJSON().name).sort(), ['common', 'extra', 'ping']);
}

void main();
