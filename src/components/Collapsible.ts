import type { APICollapsibleComponent, ComponentType } from '../types';
import { type CollapsibleItemComponents, componentFactory } from '.';
import { BaseComponent } from './BaseComponent';

export interface CollapsibleItemComponent {
	label: string;
	description: string | undefined;
	expanded: boolean | undefined;
	components: CollapsibleItemComponents[];
}

export class CollapsibleComponent extends BaseComponent<ComponentType.Collapsible> {
	protected _items: CollapsibleItemComponent[];
	constructor(data: APICollapsibleComponent) {
		super(data);
		this._items = data.items.map(item => ({
			label: item.label,
			description: item.description,
			expanded: item.expanded,
			components: item.components.map(componentFactory) as CollapsibleItemComponents[],
		}));
	}

	get id() {
		return this.data.id;
	}

	get items() {
		return this._items;
	}
}
