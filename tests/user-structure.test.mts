import { describe, expect, test } from 'vitest';
import { User } from '../src/structures';

function createUser(data: { username: string; discriminator: string; global_name?: string | null }) {
	return new User({} as never, { id: '100000000000000001', avatar: null, ...data } as never);
}

describe('User.tag', () => {
	test('prefers the global name, then omits migrated discriminators and keeps legacy ones', () => {
		expect(createUser({ username: 'pepe', discriminator: '0' }).tag).toBe('pepe');
		expect(createUser({ username: 'pepe', discriminator: '1234' }).tag).toBe('pepe#1234');
		expect(createUser({ username: 'pepe', discriminator: '0', global_name: 'Pepe' }).tag).toBe('Pepe');
	});
});
