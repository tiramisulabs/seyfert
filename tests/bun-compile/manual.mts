import assert from 'node:assert/strict';
import { HttpClient } from 'seyfert';

const client = new HttpClient({
	getRC: () => ({ token: '', locations: { base: 'src' }, applicationId: '123', publicKey: 'test' }),
	modules: { commands: {} },
});
await assert.rejects(client.start(), { code: 'INVALID_TOKEN', message: /--compile-autoload-dotenv/ });
