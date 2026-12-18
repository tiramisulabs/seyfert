import type {
	ButtonInteraction,
	ChannelSelectMenuInteraction,
	ComponentCommand,
	MentionableSelectMenuInteraction,
	MenuActionItemInteraction,
	RoleSelectMenuInteraction,
	StringSelectMenuInteraction,
	UserSelectMenuInteraction,
} from '..';

import type { ReturnCache } from '../cache';
import type { GuildMemberStructure, GuildStructure, MessageStructure } from '../client/transformers';
import type {
	CommandMetadata,
	ExtendContext,
	GlobalMetadata,
	ResolvedRegisteredMiddlewares,
	UsingClient,
} from '../commands';
import type { BaseContext } from '../commands/basecontext';
import type { ComponentInteractionMessageUpdate, MakeRequired } from '../common';
import { ComponentType } from '../types';
import { InteractionResponseContext } from './interactioncontext';

// Explicit variance avoids resolving middleware metadata while comparing narrowed interaction contexts.
export interface ComponentContext<
	out Type extends keyof ContextComponentCommandInteractionMap = keyof ContextComponentCommandInteractionMap,
	in M extends keyof ResolvedRegisteredMiddlewares<M> = never,
	out StringSelectValues extends string[] = string[],
> extends BaseContext,
		ExtendContext {}

export class ComponentContext<
	out Type extends keyof ContextComponentCommandInteractionMap,
	in M extends keyof ResolvedRegisteredMiddlewares<M> = never,
	out StringSelectValues extends string[] = string[],
> extends InteractionResponseContext<ContextComponentCommandInteractionMap<StringSelectValues>[Type]> {
	/**
	 * Creates a new instance of the ComponentContext class.
	 * @param client - The UsingClient instance.
	 * @param interaction - The component interaction object.
	 */
	constructor(
		readonly client: UsingClient,
		public interaction: ContextComponentCommandInteractionMap<StringSelectValues>[Type],
	) {
		super(client, interaction);
	}

	command!: ComponentCommand;
	metadata: CommandMetadata<M> = {} as never;
	globalMetadata: GlobalMetadata = {};

	/**
	 * Gets the custom ID of the interaction.
	 */
	get customId() {
		return this.interaction.customId;
	}

	get message(): MessageStructure {
		return this.interaction.message;
	}

	/**
	 * ACK an interaction and edit the original message later; the user does not see a loading state
	 */
	deferUpdate() {
		return this.interaction.deferUpdate();
	}

	update(body: ComponentInteractionMessageUpdate) {
		return this.interaction.update(body);
	}

	isComponent(): this is ComponentContext<keyof ContextComponentCommandInteractionMap, M, StringSelectValues> {
		return true;
	}

	isButton(): this is ComponentContext<'Button', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.Button;
	}

	isMenuActionItem(): this is ComponentContext<'MenuActionItem', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.MenuActionItem;
	}

	isChannelSelectMenu(): this is ComponentContext<'ChannelSelect', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.ChannelSelect;
	}

	isRoleSelectMenu(): this is ComponentContext<'RoleSelect', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.RoleSelect;
	}

	isMentionableSelectMenu(): this is ComponentContext<'MentionableSelect', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.MentionableSelect;
	}

	isUserSelectMenu(): this is ComponentContext<'UserSelect', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.UserSelect;
	}

	isStringSelectMenu(): this is ComponentContext<'StringSelect', M, StringSelectValues> {
		return this.interaction.componentType === ComponentType.StringSelect;
	}

	inGuild(): this is GuildComponentContext<Type, M, StringSelectValues> {
		return !!this.guildId;
	}
}

export interface ContextComponentCommandInteractionMap<StringSelectValues extends string[] = string[]> {
	Button: ButtonInteraction;
	MenuActionItem: MenuActionItemInteraction;
	StringSelect: StringSelectMenuInteraction<StringSelectValues>;
	UserSelect: UserSelectMenuInteraction;
	RoleSelect: RoleSelectMenuInteraction;
	MentionableSelect: MentionableSelectMenuInteraction;
	ChannelSelect: ChannelSelectMenuInteraction;
}

export interface GuildComponentContext<
	out Type extends keyof ContextComponentCommandInteractionMap,
	in M extends keyof ResolvedRegisteredMiddlewares<M> = never,
	out StringSelectValues extends string[] = string[],
> extends Omit<MakeRequired<ComponentContext<Type, M, StringSelectValues>, 'guildId' | 'member'>, 'guild' | 'me'> {
	guild(mode?: 'rest' | 'flow'): Promise<GuildStructure<'cached' | 'api'>>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;

	me(mode?: 'rest' | 'flow'): Promise<GuildMemberStructure>;
	me(mode: 'cache'): ReturnCache<GuildMemberStructure | undefined>;
}
