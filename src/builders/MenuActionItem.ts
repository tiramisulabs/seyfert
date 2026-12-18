import { createValidationMetadata, type EmojiResolvable, resolvePartialEmoji, SeyfertError } from '../common';
import {
	type APIMenuActionItemComponent,
	type APIMenuActionItemComponentWithURL,
	type APIMessageComponentEmoji,
	ComponentType,
	MenuActionItemStyle,
} from '../types';
import { BaseComponentBuilder } from './Base';

/**
 * Represents a single action inside an {@link OverflowMenuGroup}.
 *
 * Default and Danger items need a custom ID and send an interaction when clicked.
 * Link items are created with `setURL()` and do not send an interaction.
 * @example
 * ```ts
 * const kick = new MenuActionItem().setCustomId('kick').setLabel('Kick');
 * const history = new MenuActionItem().setURL('https://example.com/history').setLabel('View History');
 * ```
 */
export class MenuActionItem extends BaseComponentBuilder<APIMenuActionItemComponent> {
	constructor(data: Partial<APIMenuActionItemComponent> = {}) {
		super({ type: ComponentType.MenuActionItem, ...data });
	}

	/**
	 * Sets the ID for the menu action item.
	 * @param id - The ID to set.
	 * @returns The modified MenuActionItem instance.
	 */
	setId(id: number) {
		this.data.id = id;
		return this;
	}

	/**
	 * Sets the custom ID sent in the interaction when the item is clicked.
	 * @param customId - The custom ID to set.
	 * @returns The modified MenuActionItem instance.
	 */
	setCustomId(customId: string) {
		(this.data as Extract<APIMenuActionItemComponent, { custom_id?: string }>).custom_id = customId;
		return this;
	}

	/**
	 * Sets the URL opened by the item and makes it a Link item.
	 * @param url - The URL to set.
	 * @returns The modified MenuActionItem instance.
	 * @remarks Discord requires `style: Link` for items with a URL, so this also sets {@link MenuActionItemStyle.Link}.
	 */
	setURL(url: string) {
		const data = this.data as Partial<APIMenuActionItemComponentWithURL>;
		data.url = url;
		data.style = MenuActionItemStyle.Link;
		return this;
	}

	/**
	 * Sets the label of the item.
	 * @param label - The label to set.
	 * @returns The modified MenuActionItem instance.
	 */
	setLabel(label: string) {
		this.data.label = label;
		return this;
	}

	/**
	 * Sets the text displayed below the label.
	 * @param description - The description to set.
	 * @returns The modified MenuActionItem instance.
	 */
	setDescription(description: string | undefined) {
		this.data.description = description;
		return this;
	}

	/**
	 * Sets the emoji displayed with the item.
	 * @param emoji - The emoji to set.
	 * @returns The modified MenuActionItem instance.
	 */
	setEmoji(emoji: EmojiResolvable) {
		const resolve = resolvePartialEmoji(emoji);
		if (!resolve)
			throw new SeyfertError('INVALID_EMOJI', {
				metadata: {
					...createValidationMetadata('EmojiResolvable', emoji, { component: 'MenuActionItem' }),
					detail: 'Invalid Emoji',
				},
			});
		this.data.emoji = resolve as APIMessageComponentEmoji;
		return this;
	}

	/**
	 * Sets whether the item is disabled.
	 * @param disabled - Whether the item should be disabled.
	 * @returns The modified MenuActionItem instance.
	 */
	setDisabled(disabled = true) {
		this.data.disabled = disabled;
		return this;
	}

	/**
	 * Sets the style of the item.
	 * @param style - The style to set.
	 * @returns The modified MenuActionItem instance.
	 */
	setStyle(style: MenuActionItemStyle) {
		this.data.style = style as never;
		return this;
	}
}
