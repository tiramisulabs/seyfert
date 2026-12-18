import {
	ActionRow,
	type APIMenuActionItemComponent,
	type APIOverflowMenuComponent,
	Button,
	type Client,
	Collapsible,
	CollapsibleItem,
	ColorPicker,
	ComponentCommand,
	type ComponentContext,
	ComponentType,
	Container,
	Label,
	MenuActionItem,
	type MenuActionItemInteraction,
	MenuActionItemStyle,
	type Message,
	type ModalContext,
	type ModalSubmitColorPickerData,
	OverflowMenu,
	OverflowMenuGroup,
	type RESTAPITopLevelComponent,
	Section,
	TextDisplay,
	Thumbnail,
	ThumbnailSize,
} from 'seyfert';

declare function expectType<T>(value: T): void;

const overflowMenu = new OverflowMenu().addGroups(
	new OverflowMenuGroup().setLabel('Moderation').addComponents(new MenuActionItem().setCustomId('kick').setLabel('Kick')),
);
expectType<APIOverflowMenuComponent>(overflowMenu.toJSON());

// Overflow Menus share action rows with buttons and can be section accessories.
new ActionRow().addComponents(new Button().setCustomId('mute'), overflowMenu);
new ActionRow<Button | OverflowMenu>().addComponents(overflowMenu);
new Section().setAccessory(overflowMenu);
new Section<OverflowMenu>().setAccessory(overflowMenu);
// @ts-expect-error overflow menus are message components, not modal label inputs
new Label().setComponent(overflowMenu);

// Collapsibles are top-level or container children, but cannot nest.
const collapsible = new Collapsible().addItems(
	new CollapsibleItem().setLabel('Fixes').setExpanded().addComponents(new TextDisplay().setContent('Fixed')),
);
new Container().addComponents(collapsible);
// @ts-expect-error a collapsible item cannot contain another collapsible
new CollapsibleItem().addComponents(collapsible);
expectType<RESTAPITopLevelComponent>(collapsible.toJSON());
declare const highLevelMessage: Parameters<Client['messages']['write']>[1];
highLevelMessage.components = [collapsible, new Container().addComponents(collapsible)];

new Label().setComponent(new ColorPicker().setCustomId('accent').setDefault('#5865F2'));
new Thumbnail().setSize(ThumbnailSize.Small);

// Menu action item payloads require the field that matches their style.
expectType<APIMenuActionItemComponent>({ type: ComponentType.MenuActionItem, custom_id: 'kick', label: 'Kick' });
expectType<APIMenuActionItemComponent>({
	type: ComponentType.MenuActionItem,
	style: MenuActionItemStyle.Link,
	url: 'https://example.com',
	label: 'Docs',
});
const linkWithCustomId = { type: ComponentType.MenuActionItem, style: MenuActionItemStyle.Link, custom_id: 'docs', label: 'Docs' } as const;
// @ts-expect-error link items need a URL instead of a custom ID
expectType<APIMenuActionItemComponent>(linkWithCustomId);
// @ts-expect-error default items need a custom ID
expectType<APIMenuActionItemComponent>({ type: ComponentType.MenuActionItem, label: 'Kick' });

class MenuActionItemCommand extends ComponentCommand {
	componentType = 'MenuActionItem' as const;
	customId = 'kick';
	run(ctx: ComponentContext<typeof this.componentType>) {
		expectType<MenuActionItemInteraction>(ctx.interaction);
		expectType<string>(ctx.customId);
	}
}
expectType<ComponentCommand>(new MenuActionItemCommand());

declare const componentContext: ComponentContext;
if (componentContext.isMenuActionItem()) expectType<MenuActionItemInteraction>(componentContext.interaction);

// Collectors can narrow callbacks to menu action item clicks.
declare const message: Message;
const collector = message.createComponentCollector();
collector.run<MenuActionItemInteraction>('kick', interaction => {
	expectType<MenuActionItemInteraction>(interaction);
});

declare const modalContext: ModalContext;
expectType<number>(modalContext.getColor('accent', true));
expectType<number | void>(modalContext.getColor('accent'));
declare const colorPickerSubmit: ModalSubmitColorPickerData;
expectType<number | null>(colorPickerSubmit.value);
