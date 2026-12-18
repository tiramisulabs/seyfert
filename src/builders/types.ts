import type {
	ComponentInteraction,
	ModalSubmitInteraction,
	StringSelectMenuInteraction,
} from '../structures/Interaction';
import type { ActionRow } from './ActionRow';
import type { Button } from './Button';
import type { Checkbox } from './Checkbox';
import type { CheckboxGroup } from './CheckboxGroup';
import type { Collapsible } from './Collapsible';
import type { ColorPicker } from './ColorPicker';
import type { Container } from './Container';
import type { File } from './File';
import type { FileUpload } from './FileUpload';
import type { Label } from './Label';
import type { MediaGallery } from './MediaGallery';
import type { MenuActionItem } from './MenuActionItem';
import type { TextInput } from './Modal';
import type { OverflowMenu } from './OverflowMenu';
import type { RadioGroup } from './RadioGroup';
import type { Section } from './Section';
import type { BuilderSelectMenus } from './SelectMenu';
import type { Separator } from './Separator';
import type { TextDisplay } from './TextDisplay';
import type { Thumbnail } from './Thumbnail';

export type ComponentCallback<
	T extends ComponentInteraction | StringSelectMenuInteraction = ComponentInteraction | StringSelectMenuInteraction,
> = (interaction: T, stop: ComponentStopCallback, refresh: ComponentRefreshCallback) => any;
export type ComponentOnErrorCallback<
	T extends ComponentInteraction | StringSelectMenuInteraction = ComponentInteraction | StringSelectMenuInteraction,
> = (interaction: T, error: unknown, stop: ComponentStopCallback, refresh: ComponentRefreshCallback) => any;
export type ComponentFilterCallback<T = ComponentInteraction> = (interaction: T) => any;
export type ComponentCollectorStopReason =
	| 'messageDelete'
	| 'channelDelete'
	| 'guildDelete'
	| 'idle'
	| 'timeout'
	| (string & {})
	| undefined;
export type ComponentOnStopCallback = (reason: ComponentCollectorStopReason, refresh: ComponentRefreshCallback) => any;
export type ComponentStopCallback = (reason: ComponentCollectorStopReason) => any;
export type ComponentRefreshCallback = () => any;
export type ModalSubmitCallback<T = ModalSubmitInteraction> = (interaction: T) => any;
export type ButtonLink = Omit<Button, 'setCustomId'>;
export type ButtonID = Omit<Button, 'setURL'>;

export type MessageBuilderComponents = Exclude<TopLevelBuilders, Label>;
export type ModalBuilderComponents = Label | TextDisplay;
export type ActionBuilderComponents = Button | BuilderSelectMenus | OverflowMenu;

export type BuilderComponents =
	| ActionRow
	| BuilderSelectMenus
	| Button
	| Section<Button | Thumbnail | OverflowMenu>
	| Thumbnail
	| TextDisplay
	| Container
	| Separator
	| MediaGallery
	| File
	| TextInput
	| Label
	| FileUpload
	| RadioGroup
	| Checkbox
	| CheckboxGroup
	| Collapsible
	| OverflowMenu
	| MenuActionItem
	| ColorPicker;

export type TopLevelBuilders = Exclude<
	BuilderComponents,
	Thumbnail | TextInput | Button | BuilderSelectMenus | OverflowMenu | MenuActionItem | ColorPicker
>;

export type FixedComponents<T = Button> = T extends Button ? ButtonLink | ButtonID : T;
export interface ListenerOptions {
	timeout?: number;
	idle?: number;
	filter?: ComponentFilterCallback;
	onPass?: ComponentFilterCallback;
	onStop?: ComponentOnStopCallback;
	onError?: ComponentOnErrorCallback;
}
