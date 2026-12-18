import type { RestOrArray } from '../common';
import { ComponentType, type RESTAPICollapsibleComponent, type RESTAPICollapsibleItem } from '../types';
import { type ActionRow, fromComponent } from '.';
import { BaseComponentBuilder } from './Base';
import type { File } from './File';
import type { MediaGallery } from './MediaGallery';
import type { Section } from './Section';
import type { Separator } from './Separator';
import type { TextDisplay } from './TextDisplay';

/**
 * Represents the component builders that can be placed inside a {@link CollapsibleItem}.
 */
export type CollapsibleItemBuilderComponents = ActionRow | Section | TextDisplay | MediaGallery | File | Separator;

/**
 * Represents a Collapsible: a layout component whose items users can expand or collapse.
 *
 * Collapsibles can be placed at the top level of a message or inside a {@link Container}, but not inside another Collapsible.
 * Expanding or collapsing happens on the user's client and does not send an interaction.
 * @example
 * ```ts
 * const collapsible = new Collapsible().addItems(
 *  new CollapsibleItem()
 *      .setLabel('Fixes')
 *      .setExpanded()
 *      .addComponents(new TextDisplay().setContent('- Fixed archer speed bug')),
 * );
 * ```
 */
export class Collapsible extends BaseComponentBuilder<RESTAPICollapsibleComponent> {
	items: CollapsibleItem[];

	constructor({ items, ...data }: Partial<RESTAPICollapsibleComponent> = {}) {
		super({ type: ComponentType.Collapsible, ...data });
		this.items = items?.map(item => new CollapsibleItem(item)) ?? [];
	}

	/**
	 * Sets the ID for the collapsible.
	 * @param id - The ID to set.
	 * @returns The modified Collapsible instance.
	 */
	setId(id: number) {
		this.data.id = id;
		return this;
	}

	/**
	 * Adds items to the collapsible.
	 * @param items - The items to add.
	 * @returns The modified Collapsible instance.
	 */
	addItems(...items: RestOrArray<CollapsibleItem>) {
		this.items = this.items.concat(items.flat());
		return this;
	}

	/**
	 * Replaces the items of the collapsible.
	 * @param items - The items to set.
	 * @returns The modified Collapsible instance.
	 */
	setItems(...items: RestOrArray<CollapsibleItem>) {
		this.items = items.flat();
		return this;
	}

	toJSON(): RESTAPICollapsibleComponent {
		return { ...this.data, items: this.items.map(item => item.toJSON()) } as RESTAPICollapsibleComponent;
	}
}

/**
 * Represents an item of a {@link Collapsible}: a plain-text label and description with the components it reveals.
 */
export class CollapsibleItem {
	data: Partial<Omit<RESTAPICollapsibleItem, 'components'>>;
	components: CollapsibleItemBuilderComponents[];

	constructor({ components, ...data }: Partial<RESTAPICollapsibleItem> = {}) {
		this.data = data;
		this.components = (components?.map(fromComponent) ?? []) as CollapsibleItemBuilderComponents[];
	}

	/**
	 * Sets the plain-text label of the item.
	 * @param label - The label to set.
	 * @returns The modified CollapsibleItem instance.
	 */
	setLabel(label: string) {
		this.data.label = label;
		return this;
	}

	/**
	 * Sets the plain-text description displayed below the label.
	 * @param description - The description to set.
	 * @returns The modified CollapsibleItem instance.
	 */
	setDescription(description: string | undefined) {
		this.data.description = description;
		return this;
	}

	/**
	 * Sets whether the item is expanded when the message is first displayed.
	 * @param expanded - Whether the item starts expanded (defaults to true).
	 * @returns The modified CollapsibleItem instance.
	 */
	setExpanded(expanded = true) {
		this.data.expanded = expanded;
		return this;
	}

	/**
	 * Adds components revealed when the item is expanded.
	 * @param components - The components to add.
	 * @returns The modified CollapsibleItem instance.
	 */
	addComponents(...components: RestOrArray<CollapsibleItemBuilderComponents>) {
		this.components = this.components.concat(components.flat());
		return this;
	}

	/**
	 * Replaces the components revealed when the item is expanded.
	 * @param components - The components to set.
	 * @returns The modified CollapsibleItem instance.
	 */
	setComponents(...components: RestOrArray<CollapsibleItemBuilderComponents>) {
		this.components = components.flat();
		return this;
	}

	toJSON(): RESTAPICollapsibleItem {
		return {
			...this.data,
			components: this.components.map(component => component.toJSON()),
		} as RESTAPICollapsibleItem;
	}
}
