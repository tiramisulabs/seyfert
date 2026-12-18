import type { APIMenuActionItemComponent, APIOverflowMenuComponent, ComponentType } from '../types';
import { BaseComponent } from './BaseComponent';

export interface OverflowMenuGroupComponent {
	label: string | undefined;
	components: MenuActionItemComponent[];
}

export class OverflowMenuComponent extends BaseComponent<ComponentType.OverflowMenu> {
	protected _groups: OverflowMenuGroupComponent[];
	constructor(data: APIOverflowMenuComponent) {
		super(data);
		this._groups = data.groups.map(group => ({
			label: group.label,
			components: group.components.map(component => new MenuActionItemComponent(component)),
		}));
	}

	get id() {
		return this.data.id;
	}

	get groups() {
		return this._groups;
	}
}

export class MenuActionItemComponent extends BaseComponent<ComponentType.MenuActionItem> {
	declare data: APIMenuActionItemComponent;

	get id() {
		return this.data.id;
	}

	get style() {
		return this.data.style;
	}

	/** The custom ID of Default and Danger items; `undefined` for Link items. */
	get customId(): string | undefined {
		return 'custom_id' in this.data ? this.data.custom_id : undefined;
	}

	/** The URL of Link items; `undefined` for Default and Danger items. */
	get url(): string | undefined {
		return 'url' in this.data ? this.data.url : undefined;
	}

	get label() {
		return this.data.label;
	}

	get description() {
		return this.data.description;
	}

	get emoji() {
		return this.data.emoji;
	}

	get disabled() {
		return this.data.disabled;
	}
}
