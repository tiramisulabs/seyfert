import type { Identify, MakeRequired } from '../../common';
import type { APIAttachment, Snowflake } from '..';
import type { ChannelType } from '../utils';

/**
 * https://docs.discord.com/developers/interactions/message-components#component-object
 */
export interface APIBaseComponent<T extends ComponentType> {
	/**
	 * The type of the component
	 */
	type: T;
}

/**
 * https://docs.discord.com/developers/interactions/message-components#component-object-component-types
 */
export enum ComponentType {
	/**
	 * Action Row component
	 */
	ActionRow = 1,
	/**
	 * Button component
	 */
	Button,
	/**
	 * Select menu for picking from defined text options
	 */
	StringSelect,
	/**
	 * Text Input component
	 */
	TextInput,
	/**
	 * Select menu for users
	 */
	UserSelect,
	/**
	 * Select menu for roles
	 */
	RoleSelect,
	/**
	 * Select menu for users and roles
	 */
	MentionableSelect,
	/**
	 * Select menu for channels
	 */
	ChannelSelect,
	/**
	 * Section for accessory
	 */
	Section,
	/**
	 * Text display component
	 */
	TextDisplay,
	/**
	 * Thumbnail component
	 */
	Thumbnail,
	/**
	 * Media Gallery component
	 */
	MediaGallery,
	/**
	 * File component
	 */
	File,
	/**
	 * Separator component
	 */
	Separator,
	/**
	 * Container component
	 */
	Container = 17,
	/**
	 * Label component
	 */
	Label,
	/**
	 * File upload component
	 */
	FileUpload,
	/**
	 * Single-choice set of options
	 */
	RadioGroup = 21,
	/**
	 * Multi-selectable group of checkboxes
	 */
	CheckboxGroup,
	/**
	 * Single checkbox for yes/no choice
	 */
	Checkbox,
	/**
	 * Expandable group of components
	 */
	Collapsible,
	/**
	 * Button that opens a menu of additional actions
	 */
	OverflowMenu,
	/**
	 * Action item inside an Overflow Menu
	 */
	MenuActionItem,
	/**
	 * Color selection input
	 */
	ColorPicker = 28,
}

/**
 * https://docs.discord.com/developers/interactions/message-components#action-rows
 */
export interface APIActionRowComponent<T extends APIActionRowComponentTypes>
	extends APIBaseComponent<ComponentType.ActionRow> {
	/**
	 * The components in the ActionRow
	 */
	components: T[];
}

/**
 * https://docs.discord.com/developers/interactions/message-components#buttons
 */
export interface APIButtonComponentBase<Style extends ButtonStyle> extends APIBaseComponent<ComponentType.Button> {
	/**
	 * The label to be displayed on the button
	 */
	label?: string;
	/**
	 * The style of the button
	 */
	style: Style;
	/**
	 * The emoji to display to the left of the text
	 */
	emoji?: APIMessageComponentEmoji;
	/**
	 * The status of the button
	 */
	disabled?: boolean;
}

export interface APIMessageComponentEmoji {
	/**
	 * Emoji id
	 */
	id?: Snowflake;
	/**
	 * Emoji name
	 */
	name?: string;
	/**
	 * Whether this emoji is animated
	 */
	animated?: boolean;
}

export interface APIButtonComponentWithCustomId
	extends APIButtonComponentBase<
		ButtonStyle.Danger | ButtonStyle.Primary | ButtonStyle.Secondary | ButtonStyle.Success
	> {
	/**
	 * The custom_id to be sent in the interaction when clicked
	 */
	custom_id: string;
}

export interface APIButtonComponentWithURL extends APIButtonComponentBase<ButtonStyle.Link> {
	/**
	 * The URL to direct users to when clicked for Link buttons
	 */
	url: string;
}

export interface APIButtonComponentWithSKUId
	extends Omit<APIButtonComponentBase<ButtonStyle.Premium>, 'custom_id' | 'emoji' | 'label'> {
	/**
	 * The id for a purchasable SKU
	 */
	sku_id: Snowflake;
}

export type APIButtonComponent =
	| APIButtonComponentWithCustomId
	| APIButtonComponentWithSKUId
	| APIButtonComponentWithURL;

/**
 * https://docs.discord.com/developers/interactions/message-components#button-object-button-styles
 */
export enum ButtonStyle {
	Primary = 1,
	Secondary,
	Success,
	Danger,
	Link,
	Premium,
}

/**
 * https://docs.discord.com/developers/interactions/message-components#text-inputs-text-input-styles
 */
export enum TextInputStyle {
	Short = 1,
	Paragraph,
}

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export interface APIBaseSelectMenuComponent<
	T extends
		| ComponentType.ChannelSelect
		| ComponentType.MentionableSelect
		| ComponentType.RoleSelect
		| ComponentType.StringSelect
		| ComponentType.UserSelect,
> extends APIBaseComponent<T> {
	/**
	 * A developer-defined identifier for the select menu, max 100 characters
	 */
	custom_id: string;
	/**
	 * Custom placeholder text if nothing is selected, max 150 characters
	 */
	placeholder?: string;
	/**
	 * The minimum number of items that must be chosen; min 0, max 25
	 *
	 * @default 1
	 */
	min_values?: number;
	/**
	 * The maximum number of items that can be chosen; max 25
	 *
	 * @default 1
	 */
	max_values?: number;
	/**
	 * Disable the select
	 *
	 * @default false
	 */
	disabled?: boolean;
	/**
	 * Whether the select is required to answer in a modal
	 *
	 * @default true
	 */
	required?: boolean;
}

export interface APIBaseAutoPopulatedSelectMenuComponent<
	T extends
		| ComponentType.ChannelSelect
		| ComponentType.MentionableSelect
		| ComponentType.RoleSelect
		| ComponentType.UserSelect,
	D extends SelectMenuDefaultValueType,
> extends APIBaseSelectMenuComponent<T> {
	/**
	 * List of default values for auto-populated select menu components
	 */
	default_values?: APISelectMenuDefaultValue<D>[];
}

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export interface APIStringSelectComponent<Value extends string = string>
	extends APIBaseSelectMenuComponent<ComponentType.StringSelect> {
	/**
	 * Specified choices in a select menu; max 25
	 */
	options: APISelectMenuOption<Value>[];
	/**
	 * Whether the string select is required to answer in a modal
	 *
	 * @default true
	 */
	required?: boolean;
}

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export type APIUserSelectComponent = APIBaseAutoPopulatedSelectMenuComponent<
	ComponentType.UserSelect,
	SelectMenuDefaultValueType.User
>;

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export type APIRoleSelectComponent = APIBaseAutoPopulatedSelectMenuComponent<
	ComponentType.RoleSelect,
	SelectMenuDefaultValueType.Role
>;

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export type APIMentionableSelectComponent = APIBaseAutoPopulatedSelectMenuComponent<
	ComponentType.MentionableSelect,
	SelectMenuDefaultValueType
>;

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export interface APIChannelSelectComponent
	extends APIBaseAutoPopulatedSelectMenuComponent<ComponentType.ChannelSelect, SelectMenuDefaultValueType.Channel> {
	/**
	 * List of channel types to include in the ChannelSelect component
	 */
	channel_types?: ChannelType[];
}

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menu-object-select-default-value-structure
 */
export enum SelectMenuDefaultValueType {
	Channel = 'channel',
	Role = 'role',
	User = 'user',
}

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menu-object-select-default-value-structure
 */
export interface APISelectMenuDefaultValue<T extends SelectMenuDefaultValueType> {
	type: T;
	id: Snowflake;
}

export type APIAutoPopulatedSelectMenuComponent =
	| APIChannelSelectComponent
	| APIMentionableSelectComponent
	| APIRoleSelectComponent
	| APIUserSelectComponent;

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menus
 */
export type APISelectMenuComponent =
	| APIChannelSelectComponent
	| APIMentionableSelectComponent
	| APIRoleSelectComponent
	| APIStringSelectComponent
	| APIUserSelectComponent;

/**
 * https://docs.discord.com/developers/interactions/message-components#select-menu-object-select-option-structure
 */
export interface APISelectMenuOption<Value extends string = string> {
	/**
	 * The user-facing name of the option (max 100 chars)
	 */
	label: string;
	/**
	 * The dev-defined value of the option (max 100 chars)
	 */
	value: Value;
	/**
	 * An additional description of the option (max 100 chars)
	 */
	description?: string;
	/**
	 * The emoji to display to the left of the option
	 */
	emoji?: APIMessageComponentEmoji;
	/**
	 * Whether this option should be already-selected by default
	 */
	default?: boolean;
}

/**
 * https://docs.discord.com/developers/interactions/message-components#text-inputs-text-input-structure
 */
export interface APITextInputComponent extends APIBaseComponent<ComponentType.TextInput> {
	id?: number;
	/**
	 * One of text input styles
	 */
	style: TextInputStyle;
	/**
	 * The custom id for the text input
	 */
	custom_id: string;
	/**
	 * Placeholder for the text input
	 */
	placeholder?: string;
	/**
	 * The pre-filled text in the text input
	 */
	value?: string;
	/**
	 * Minimal length of text input
	 */
	min_length?: number;
	/**
	 * Maximal length of text input
	 */
	max_length?: number;
	/**
	 * Whether or not this text input is required or not
	 */
	required?: boolean;
}

/**
 * https://docs.discord.com/developers/resources/channel#channel-object-channel-flags
 */
export enum ChannelFlags {
	/**
	 * @unstable This channel flag is currently not documented by Discord but has a known value which we will try to keep up to date.
	 */
	GuildFeedRemoved = 1 << 0,
	/**
	 * This thread is pinned to the top of its parent forum channel
	 */
	Pinned = 1 << 1,
	/**
	 * @unstable This channel flag is currently not documented by Discord but has a known value which we will try to keep up to date.
	 */
	ActiveChannelsRemoved = 1 << 2,
	/**
	 * Whether a tag is required to be specified when creating a thread in a forum channel.
	 * Tags are specified in the `applied_tags` field
	 */
	RequireTag = 1 << 4,
	/**
	 * @unstable This channel flag is currently not documented by Discord but has a known value which we will try to keep up to date.
	 */
	IsSpam = 1 << 5,
	/**
	 * @unstable This channel flag is currently not documented by Discord but has a known value which we will try to keep up to date.
	 */
	IsGuildResourceChannel = 1 << 7,
	/**
	 * @unstable This channel flag is currently not documented by Discord but has a known value which we will try to keep up to date.
	 */
	ClydeAI = 1 << 8,
	/**
	 * @unstable This channel flag is currently not documented by Discord but has a known value which we will try to keep up to date.
	 */
	IsScheduledForDeletion = 1 << 9,
	/**
	 * Whether media download options are hidden.
	 */
	HideMediaDownloadOptions = 1 << 15,
	/**
	 * Discord obfuscated this channel because the bot cannot view it.
	 * Its name is `___hidden___` and other sensitive fields are cleared until the bot gains `VIEW_CHANNEL`.
	 *
	 * See https://docs.discord.com/developers/change-log#channel-obfuscation-for-users-and-bots
	 */
	ChannelObfuscated = 1 << 17,
	/**
	 * This channel is a Spoiler Channel i.e. users must opt in to view its contents.
	 */
	IsSpoilerChannel = 1 << 21,
}

/**
 * https://docs.discord.com/developers/interactions/message-components#message-components
 */
export type APIMessageComponent = APIActionRowComponent<APIMessageActionRowComponent> | APIMessageActionRowComponent;
export type APIModalComponent = APIActionRowComponent<APIModalActionRowComponent> | APIModalActionRowComponent;

export type APIActionRowComponentTypes = APIMessageActionRowComponent | APIModalActionRowComponent;

/**
 * https://docs.discord.com/developers/interactions/message-components#message-components
 */
export type APIMessageActionRowComponent = APIButtonComponent | APISelectMenuComponent | APIOverflowMenuComponent;

export type APIComponents =
	| APIFileUploadComponent
	| APIMessageActionRowComponent
	| APIModalActionRowComponent
	| APIContainerComponent
	| APIContainerComponents
	| APITopLevelComponent
	| APILabelComponent
	| APIRadioGroupComponent
	| APICheckboxGroupComponent
	| APICheckboxComponent
	| APICollapsibleComponent
	| APIOverflowMenuComponent
	| APIMenuActionItemComponent
	| APIColorPickerComponent;

// Modal components
export type APIModalActionRowComponent = APITextInputComponent;

/**
 * https://docs.discord.com/developers/components/reference#section
 *
 * A Section is a top-level layout component that allows you to join text contextually with an accessory.
 */
export interface APISectionComponent extends APIBaseComponent<ComponentType.Section> {
	/** Optional identifier for component */
	id?: number;
	/**	One to three text components */
	components: APITextDisplayComponent[];
	/** A button, thumbnail, or overflow menu component */
	accessory: APIButtonComponent | APIThumbnailComponent | APIOverflowMenuComponent;
}

/**
 * https://docs.discord.com/developers/components/reference#text-display
 *
 * A Text Display is a top-level content component that allows you to add text to your message formatted with markdown and mention users and roles. This is similar to the content field of a message, but allows you to add multiple text components, controlling the layout of your message.
 * Text Displays are only available in messages.
 */
export interface APITextDisplayComponent extends APIBaseComponent<ComponentType.TextDisplay> {
	/** Optional identifier for component */
	id?: number;
	/** Text that will be displayed similar to a message */
	content: string;
}

/**
 * https://docs.discord.com/developers/components/reference#thumbnail
 *
 * A Thumbnail is a content component that is a small image only usable as an accessory in a section. The preview comes from an url or attachment through the unfurled media item structure.
 * Thumbnails are only available in messages as an accessory in a section.
 */
export interface APIThumbnailComponent extends APIBaseComponent<ComponentType.Thumbnail> {
	/** Optional identifier for component */
	id?: number;
	/**	A url or attachment */
	media: APIUnfurledMediaItem;
	/** Alt text for the media */
	description?: string;
	/** Whether the thumbnail should be a spoiler (or blurred out). Defaults to false */
	spoiler?: boolean;
	/** How large the thumbnail displays. Defaults to {@link ThumbnailSize.LargeResponsive} */
	size?: ThumbnailSize;
}

/**
 * https://docs.discord.com/developers/components/reference#thumbnail-thumbnail-sizes
 *
 * Responsive sizes switch to a smaller size when the message has less room to display, such as on mobile.
 */
export enum ThumbnailSize {
	LargeResponsive,
	Large,
	MediumResponsive,
	Medium,
	Small,
}

/**
 * https://docs.discord.com/developers/components/reference#media-gallery
 *
 * A Media Gallery is a top-level content component that allows you to display 1-10 media attachments in an organized gallery format. Each item can have optional descriptions and can be marked as spoilers.
 * Media Galleries are only available in messages.
 */
export interface APIMediaGalleryComponent extends APIBaseComponent<ComponentType.MediaGallery> {
	/** Optional identifier for component */
	id?: number;
	/** 1 to 10 media gallery items */
	items: APIMediaGalleryItems[];
}

export interface APIMediaGalleryItems {
	/** A url or attachment */
	media: APIUnfurledMediaItem;
	/** Alt text for the media */
	description?: string;
	/** Whether the thumbnail should be a spoiler (or blurred out). Defaults to false */
	spoiler?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#file
 *
 * A File is a top-level component that allows you to display an uploaded file as an attachment to the message and reference it in the component. Each file component can only display 1 attached file, but you can upload multiple files and add them to different file components within your payload. This is similar to the embeds field of a message but allows you to control the layout of your message by using this anywhere as a component.
 * Files are only available in messages.
 */
export interface APIFileComponent extends APIBaseComponent<ComponentType.File> {
	/** Optional identifier for component */
	id?: number;
	/** This unfurled media item is unique in that it only supports attachment references using the attachment://<filename> syntax */
	file: APIUnfurledMediaItem;
	/** Whether the media should be a spoiler (or blurred out). Defaults to false */
	spoiler?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#separator
 *
 * A Separator is a top-level layout component that adds vertical padding and visual division between other components.
 */
export interface APISeparatorComponent extends APIBaseComponent<ComponentType.Separator> {
	/** Optional identifier for component */
	id?: number;
	/** Whether a visual divider should be displayed in the component. Defaults to true */
	divider?: boolean;
	/** Size of separator padding—1 for small padding, 2 for large padding. Defaults to 1 */
	spacing?: Spacing;
}

export enum Spacing {
	/** For small padding */
	Small = 1,
	/** For large padding */
	Large,
}

export type APIContainerComponents =
	| APIActionRowComponent<APIActionRowComponentTypes>
	| APITextDisplayComponent
	| APISectionComponent
	| APIMediaGalleryComponent
	| APIFileComponent
	| APISeparatorComponent
	| APIThumbnailComponent
	| APICollapsibleComponent;

/**
 * https://docs.discord.com/developers/components/reference#container
 */
export interface APIContainerComponent extends APIBaseComponent<ComponentType.Container> {
	/** Optional identifier for component */
	id?: number;
	/** Child components: action rows, text displays, sections, media galleries, separators, files, or collapsibles */
	components: APIContainerComponents[];
	/** Color for the accent on the container as RGB from 0x000000 to 0xFFFFFF */
	accent_color?: number;
	/** Whether the container should be a spoiler (or blurred out). Defaults to false. */
	spoiler?: boolean;
}

export type APILabelComponents =
	| APITextInputComponent
	| APISelectMenuComponent
	| APIFileUploadComponent
	| APIRadioGroupComponent
	| APICheckboxGroupComponent
	| APICheckboxComponent
	| APIColorPickerComponent;

/**
 * https://docs.discord.com/developers/components/reference#label
 */
export interface APILabelComponent extends APIBaseComponent<ComponentType.Label> {
	/** Optional identifier for component */
	id?: number;
	/** The label text */
	label: string;
	/** An optional description textfor the label */
	description?: string;
	/** 	The component within the label */
	component: APILabelComponents;
}

/**
 * https://docs.discord.com/developers/reference#file-type-filtering
 */
export type FileUploadType = 'audio' | 'image' | 'video' | `.${string}`;

/**
 * https://docs.discord.com/developers/components/reference#file-upload
 */
export interface APIFileUploadComponent extends APIBaseComponent<ComponentType.FileUpload> {
	/** Optional identifier for component */
	id?: number;
	/** ID for the file upload; max 100 characters */
	custom_id: string;
	/** Minimum number of items that must be uploaded (defaults to 1); min 0, max 10 */
	min_values?: number;
	/** Maximum number of items that can be uploaded (defaults to 1); min 0, max 10 */
	max_values?: number;
	/** Whether the file upload is required (defaults to false) */
	required?: boolean;
	/** File types to accept; can contain media groups or dot-prefixed file extensions (maximum of 10) */
	file_types?: FileUploadType[];
}

/**
 * https://docs.discord.com/developers/components/reference#radio-group
 */
export interface APIRadioGroupComponent extends APIBaseComponent<ComponentType.RadioGroup> {
	/** Optional identifier for component */
	id?: number;
	/** Developer-defined identifier for the input; 1-100 characters */
	custom_id: string;
	/**	List of options to show; min 2, max 10 */
	options: APIRadioGroupOption[];
	/** Whether a selection is required to submit the modal (defaults to true) */
	required?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#radio-group-option-structure
 */
export interface APIRadioGroupOption {
	/** Dev-defined value of the option; max 100 characters */
	value: string;
	/** User-facing name of the option; max 100 characters */
	label: string;
	/** Additional description of the option; max 100 characters */
	description?: string;
	/** Shows the option as selected by default */
	default?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#checkbox-group
 */
export interface APICheckboxGroupComponent extends APIBaseComponent<ComponentType.CheckboxGroup> {
	/** Optional identifier for component */
	id?: number;
	/** Developer-defined identifier for the input; 1-100 characters */
	custom_id: string;
	/** List of options to show; min 2, max 10 */
	options: APICheckboxGroupOption[];
	/** Minimum number of items that must be chosen; min 0, max 10 (defaults to 1); if set to 0 required must be false */
	min_values?: number;
	/** Maximum number of items that can be chosen; min 1, max 10 (defaults to the number of options) */
	max_values?: number;
	/** Whether a selection is required to submit the modal (defaults to true) */
	required?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#checkbox-group-option-structure
 */
export interface APICheckboxGroupOption {
	/** Dev-defined value of the option; max 100 characters */
	value: string;
	/** User-facing name of the option; max 100 characters */
	label: string;
	/** Additional description of the option; max 100 characters */
	description?: string;
	/** Shows the option as selected by default */
	default?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#checkbox
 */
export interface APICheckboxComponent extends APIBaseComponent<ComponentType.Checkbox> {
	/** Optional identifier for component */
	id?: number;
	/** Developer-defined identifier for the input; 1-100 characters */
	custom_id: string;
	/** Whether the checkbox is selected by default */
	default?: boolean;
}

/**
 * https://docs.discord.com/developers/components/reference#collapsible-collapsible-item-child-components
 */
export type APICollapsibleItemComponents =
	| APIActionRowComponent<APIMessageActionRowComponent>
	| APISectionComponent
	| APITextDisplayComponent
	| APIMediaGalleryComponent
	| APIFileComponent
	| APISeparatorComponent;

/**
 * https://docs.discord.com/developers/components/reference#collapsible-collapsible-item-structure
 */
export interface APICollapsibleItem {
	/** Text displayed for the item; 1-100 characters, plain text */
	label: string;
	/** Text displayed below the label; 1-100 characters, plain text */
	description?: string;
	/** Whether the item is expanded when the message is first displayed (defaults to false) */
	expanded?: boolean;
	/** Components shown when the item is expanded; at least 1 */
	components: APICollapsibleItemComponents[];
}

/**
 * https://docs.discord.com/developers/components/reference#collapsible
 *
 * Available in messages at the top level or inside a Container, but not inside another Collapsible.
 * Expanding or collapsing an item happens on the user's client and does not send an interaction.
 */
export interface APICollapsibleComponent extends APIBaseComponent<ComponentType.Collapsible> {
	/** Optional identifier for component */
	id?: number;
	/** 1 to 10 collapsible items */
	items: APICollapsibleItem[];
}

/**
 * https://docs.discord.com/developers/components/reference#menu-action-item-menu-action-item-styles
 */
export enum MenuActionItemStyle {
	/** A standard action; requires `custom_id` */
	Default = 1,
	/** An action with irreversible consequences; requires `custom_id` */
	Danger,
	/** Navigates to a URL without sending an interaction; requires `url` */
	Link,
}

/**
 * https://docs.discord.com/developers/components/reference#menu-action-item-menu-action-item-structure
 */
export interface APIMenuActionItemComponentBase<Style extends MenuActionItemStyle>
	extends APIBaseComponent<ComponentType.MenuActionItem> {
	/** Optional identifier for component */
	id?: number;
	/** Text that appears on the item; 1-80 characters */
	label: string;
	/** Text that appears below the label; 1-100 characters */
	description?: string;
	/** The style of the item */
	style?: Style;
	/** The emoji displayed with the item */
	emoji?: APIMessageComponentEmoji;
	/** Whether the item is disabled (defaults to false) */
	disabled?: boolean;
}

export interface APIMenuActionItemComponentWithCustomId
	extends APIMenuActionItemComponentBase<MenuActionItemStyle.Default | MenuActionItemStyle.Danger> {
	/** Developer-defined identifier sent in the interaction when clicked; 1-100 characters */
	custom_id: string;
}

export interface APIMenuActionItemComponentWithURL extends APIMenuActionItemComponentBase<MenuActionItemStyle.Link> {
	style: MenuActionItemStyle.Link;
	/** URL opened when clicked; max 512 characters */
	url: string;
}

export type APIMenuActionItemComponent = APIMenuActionItemComponentWithCustomId | APIMenuActionItemComponentWithURL;

/**
 * https://docs.discord.com/developers/components/reference#overflow-menu-overflow-menu-group-structure
 */
export interface APIOverflowMenuGroup {
	/** Header text displayed above the group; 1-80 characters */
	label?: string;
	/** 1 to 8 Menu Action Items */
	components: APIMenuActionItemComponent[];
}

/**
 * https://docs.discord.com/developers/components/reference#overflow-menu
 *
 * Available in messages inside an Action Row (with Buttons and other Overflow Menus) or as a Section accessory.
 */
export interface APIOverflowMenuComponent extends APIBaseComponent<ComponentType.OverflowMenu> {
	/** Optional identifier for component */
	id?: number;
	/** 1 to 8 groups; max 8 Menu Action Items across all groups */
	groups: APIOverflowMenuGroup[];
}

/**
 * https://docs.discord.com/developers/components/reference#color-picker
 *
 * Available in modals inside a Label. Colors are RGB integers from 0x000000 to 0xFFFFFF.
 */
export interface APIColorPickerComponent extends APIBaseComponent<ComponentType.ColorPicker> {
	/** Optional identifier for component */
	id?: number;
	/** Developer-defined identifier for the input; 1-100 characters */
	custom_id: string;
	/** Whether a color is required to submit the modal (defaults to true) */
	required?: boolean;
	/** Color pre-selected when the modal opens, from 0x000000 to 0xFFFFFF */
	default?: number;
}

/**
 * https://docs.discord.com/developers/components/reference#unfurled-media-item-structure
 *
 * Only `url` is set by apps; every other field is filled in by Discord on received components.
 */
export interface APIUnfurledMediaItem
	extends Identify<
		MakeRequired<Partial<Pick<APIAttachment, 'url' | 'proxy_url' | 'height' | 'width' | 'content_type'>>, 'url'>
	> {
	/**
	 * Thumbhash placeholder for images and videos
	 */
	placeholder?: string;
	/**
	 * Version of the placeholder for images and videos
	 */
	placeholder_version?: number;
	/**
	 * Unfurled media item flags combined as a bitfield
	 */
	flags?: UnfurledMediaItemFlags;
	/**
	 * Results of Discord's content scanning, present once the media has been scanned
	 */
	content_scan_metadata?: APIUnfurledMediaItemContentScanMetadata;
	/**
	 * ID of the uploaded attachment, present only when the media was uploaded as an attachment
	 */
	attachment_id?: Snowflake;
}

/**
 * https://docs.discord.com/developers/components/reference#unfurled-media-item-flags
 */
export enum UnfurledMediaItemFlags {
	/**
	 * This image is animated
	 */
	IsAnimated = 1 << 0,
}

/**
 * https://docs.discord.com/developers/components/reference#unfurled-media-item
 */
export interface APIUnfurledMediaItemContentScanMetadata {
	/**
	 * Content scan metadata flags combined as a bitfield
	 */
	flags: UnfurledMediaItemContentScanFlags;
}

/**
 * https://docs.discord.com/developers/components/reference#unfurled-media-item-content-scan-metadata-flags
 */
export enum UnfurledMediaItemContentScanFlags {
	/**
	 * Discord's content scanning flagged the media as explicit
	 */
	IsExplicitContent = 1 << 0,
	/**
	 * Discord's content scanning flagged the media as gore
	 */
	IsGoreContent = 1 << 1,
	/**
	 * Discord's content scanning flagged the media as self-harm
	 */
	IsSelfHarmContent = 1 << 2,
}

export type APITopLevelComponent =
	| APIContainerComponent
	| APIActionRowComponent<APIActionRowComponentTypes>
	| APIFileComponent
	| APIMediaGalleryComponent
	| APISectionComponent
	| APISeparatorComponent
	| APITextDisplayComponent
	| APILabelComponent
	| APICollapsibleComponent;
