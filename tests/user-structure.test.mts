import { createMockBot, mockWorld, Routes } from '@slipher/testing';
import { describe, expect, test } from 'vitest';
import { User } from '../src/structures';
import { GatewayIntentBits } from '../src/types';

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

describe('UsersShorter.deleteDM', () => {
	test.each([0, GatewayIntentBits.DirectMessages])(
		'closes the DM and evicts it by recipient id (intents: %i)',
		async intents => {
			const world = mockWorld();
			const user = world.registerUser();
			await using bot = await createMockBot({ world });
			bot.client.cache.intents = intents;
			const dm = await bot.client.users.createDM(user.id);

			await bot.client.users.deleteDM(user.id, 'done');

			expect(dm.id).not.toBe(user.id);
			expect(bot.restCalls(Routes.createDm)).toHaveLength(1);
			expect(bot.restCalls(Routes.deleteChannel)).toEqual([
				expect.objectContaining({ params: { channelId: dm.id }, reason: 'done' }),
			]);
			expect((await bot.client.cache.channels!.get(user.id))?.id).toBeUndefined();
		},
	);
});
