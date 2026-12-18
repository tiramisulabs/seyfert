import { createValidationMetadata, type RestOrArray, SeyfertError } from '../common';
import { type APIOverflowMenuComponent, type APIOverflowMenuGroup, ComponentType } from '../types';
import { BaseComponentBuilder } from './Base';
import { MenuActionItem } from './MenuActionItem';

/**
 * Represents an Overflow Menu: a button that opens a menu of grouped {@link MenuActionItem}s.
 *
 * Overflow Menus can be placed in an {@link ActionRow} alongside Buttons, or as a {@link Section} accessory.
 * @example
 * ```ts
 * const menu = new OverflowMenu().addGroups(
 *  new OverflowMenuGroup()
 *      .setLabel('Moderation')
 *      .addComponents(
 *          new MenuActionItem().setCustomId('kick').setLabel('Kick'),
 *          new MenuActionItem().setCustomId('ban').setLabel('Ban').setStyle(MenuActionItemStyle.Danger),
 *      ),
 * );
 * ```
 */
export class OverflowMenu extends BaseComponentBuilder<APIOverflowMenuComponent> {
	groups: OverflowMenuGroup[];

	constructor({ groups, ...data }: Partial<APIOverflowMenuComponent> = {}) {
		super({ type: ComponentType.OverflowMenu, ...data });
		this.groups = groups?.map(group => new OverflowMenuGroup(group)) ?? [];
	}

	/**
	 * Sets the ID for the overflow menu.
	 * @param id - The ID to set.
	 * @returns The modified OverflowMenu instance.
	 */
	setId(id: number) {
		this.data.id = id;
		return this;
	}

	/**
	 * Adds groups to the overflow menu.
	 * @param groups - The groups to add.
	 * @returns The modified OverflowMenu instance.
	 */
	addGroups(...groups: RestOrArray<OverflowMenuGroup>) {
		this.groups = this.groups.concat(groups.flat());
		return this;
	}

	/**
	 * Adds menu action items without a group header.
	 *
	 * Items are appended to the last group when it has no label; otherwise a new unlabeled group is created.
	 * Use {@link OverflowMenu.addGroups} for labeled groups.
	 * @param items - The items to add.
	 * @returns The modified OverflowMenu instance.
	 * @example
	 * ```ts
	 * new OverflowMenu().addItems(
	 *  new MenuActionItem().setCustomId('edit').setLabel('Edit'),
	 *  new MenuActionItem().setURL('https://example.com/docs').setLabel('Docs'),
	 * );
	 * ```
	 */
	addItems(...items: RestOrArray<MenuActionItem>) {
		let group = this.groups.at(-1);
		if (!group || group.data.label !== undefined) {
			group = new OverflowMenuGroup();
			this.groups.push(group);
		}
		group.addComponents(items.flat());
		return this;
	}

	/**
	 * Replaces the groups of the overflow menu.
	 * @param groups - The groups to set.
	 * @returns The modified OverflowMenu instance.
	 */
	setGroups(...groups: RestOrArray<OverflowMenuGroup>) {
		this.groups = groups.flat();
		return this;
	}

	/**
	 * Serializes the overflow menu.
	 * @throws {SeyfertError} When there are not 1 to 8 groups, a group is empty, or there are more than 8 items across all groups.
	 */
	toJSON(): APIOverflowMenuComponent {
		const groups = this.groups.map(group => group.toJSON());
		if (groups.length < 1 || groups.length > 8)
			throw new SeyfertError('INVALID_OPTIONS_LENGTH', {
				metadata: {
					...createValidationMetadata('number of groups between 1 and 8', groups.length, {
						component: 'OverflowMenu',
					}),
					detail: `OverflowMenu has an invalid groups length: expected between 1 and 8, received ${groups.length}.`,
				},
			});
		const emptyGroup = groups.findIndex(group => group.components.length === 0);
		if (emptyGroup !== -1)
			throw new SeyfertError('INVALID_OPTIONS_LENGTH', {
				metadata: {
					...createValidationMetadata('at least 1 menu action item in every group', 0, {
						component: 'OverflowMenu',
						group: emptyGroup,
					}),
					detail: `OverflowMenu group ${emptyGroup} has no menu action items.`,
				},
			});
		const itemCount = groups.reduce((count, group) => count + group.components.length, 0);
		if (itemCount > 8)
			throw new SeyfertError('INVALID_OPTIONS_LENGTH', {
				metadata: {
					...createValidationMetadata('at most 8 menu action items across all groups', itemCount, {
						component: 'OverflowMenu',
					}),
					detail: `OverflowMenu has an invalid items length: expected at most 8 across all groups, received ${itemCount}.`,
				},
			});
		return { ...this.data, groups } as APIOverflowMenuComponent;
	}
}

/**
 * Represents a group of {@link MenuActionItem}s inside an {@link OverflowMenu}, with an optional header label.
 */
export class OverflowMenuGroup {
	data: Omit<APIOverflowMenuGroup, 'components'>;
	components: MenuActionItem[];

	constructor({ components, ...data }: Partial<APIOverflowMenuGroup> = {}) {
		this.data = data;
		this.components = components?.map(component => new MenuActionItem(component)) ?? [];
	}

	/**
	 * Sets the header text displayed above the group.
	 * @param label - The label to set.
	 * @returns The modified OverflowMenuGroup instance.
	 */
	setLabel(label: string | undefined) {
		this.data.label = label;
		return this;
	}

	/**
	 * Adds menu action items to the group.
	 * @param components - The items to add.
	 * @returns The modified OverflowMenuGroup instance.
	 */
	addComponents(...components: RestOrArray<MenuActionItem>) {
		this.components = this.components.concat(components.flat());
		return this;
	}

	/**
	 * Replaces the menu action items of the group.
	 * @param components - The items to set.
	 * @returns The modified OverflowMenuGroup instance.
	 */
	setComponents(...components: RestOrArray<MenuActionItem>) {
		this.components = components.flat();
		return this;
	}

	toJSON(): APIOverflowMenuGroup {
		return { ...this.data, components: this.components.map(component => component.toJSON()) };
	}
}
