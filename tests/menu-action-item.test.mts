import { createMockBot } from '@slipher/testing';
import { describe, expect, test, vi } from 'vitest';
import { ComponentCommand, type ComponentContext, ComponentType, InteractionType } from '../lib';

const runs = vi.fn();

class KickMenuItem extends ComponentCommand {
	componentType = 'MenuActionItem' as const;
	customId = 'kick';
	run(ctx: ComponentContext<typeof this.componentType>) {
		runs(ctx.customId, ctx.isMenuActionItem(), ctx.isButton());
	}
}

class KickButton extends ComponentCommand {
	componentType = 'Button' as const;
	customId = 'kick';
	run = vi.fn();
}

describe('menu action item interactions', () => {
	test('route to component commands registered for MenuActionItem only', async () => {
		await using bot = await createMockBot({ components: [KickMenuItem, KickButton] });
		const reply = vi.fn(async () => {});
		const message = {
			id: '200000000000000000',
			channel_id: '300000000000000000',
			author: { id: '400000000000000000', username: 'bot' },
			content: '',
			timestamp: new Date(0).toISOString(),
			embeds: [],
			attachments: [],
			mentions: [],
			mention_roles: [],
			components: [],
		};

		await bot.client.handleCommand.interaction(
			{
				id: '500000000000000000',
				application_id: bot.client.applicationId,
				type: InteractionType.MessageComponent,
				token: 'token',
				version: 1,
				locale: 'en-US',
				channel: { id: message.channel_id, type: 0 },
				channel_id: message.channel_id,
				user: { id: '600000000000000000', username: 'user' },
				app_permissions: '0',
				entitlements: [],
				message,
				data: { component_type: ComponentType.MenuActionItem, custom_id: 'kick' },
			} as never,
			0,
			reply as never,
		);

		expect(runs).toHaveBeenCalledWith('kick', true, false);
		expect(bot.client.components.commands.find(command => command instanceof KickButton)?.run).not.toHaveBeenCalled();
	});
});
