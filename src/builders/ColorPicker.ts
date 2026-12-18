import { type ColorResolvable, resolveColor } from '../common';
import { type APIColorPickerComponent, ComponentType } from '../types';
import { BaseComponentBuilder } from './Base';

/**
 * Represents a Color Picker modal input. It must be placed inside a {@link Label}.
 *
 * The submitted color is an RGB integer, read with `ModalSubmitInteraction#getColor`.
 * @example
 * ```ts
 * const label = new Label()
 *  .setLabel('Accent color')
 *  .setComponent(new ColorPicker().setCustomId('accent').setDefault('#5865F2'));
 * ```
 */
export class ColorPicker extends BaseComponentBuilder<APIColorPickerComponent> {
	constructor(data: Partial<APIColorPickerComponent> = {}) {
		super({ type: ComponentType.ColorPicker, ...data });
	}

	/**
	 * Sets the ID for the color picker.
	 * @param id - The ID to set.
	 * @returns The current ColorPicker instance.
	 */
	setId(id: number) {
		this.data.id = id;
		return this;
	}

	/**
	 * Sets the custom ID for the color picker.
	 * @param customId - The custom ID to set.
	 * @returns The current ColorPicker instance.
	 */
	setCustomId(customId: string) {
		this.data.custom_id = customId;
		return this;
	}

	/**
	 * Sets whether a color is required to submit the modal.
	 * @param required - Whether the color picker is required (true by Discord's default).
	 * @returns The current ColorPicker instance.
	 */
	setRequired(required: boolean) {
		this.data.required = required;
		return this;
	}

	/**
	 * Sets the color pre-selected when the modal opens.
	 * @param color - The color resolvable (e.g., hex code, color name, integer), or undefined to clear it.
	 * @returns The current ColorPicker instance.
	 */
	setDefault(color: ColorResolvable | undefined) {
		this.data.default = color === undefined ? undefined : resolveColor(color);
		return this;
	}
}
