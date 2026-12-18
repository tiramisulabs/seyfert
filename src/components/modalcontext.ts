import type { Attachment, ModalCommand, ModalSubmitInteraction, ResolvedChannel, ReturnCache } from '..';
import type {
	GuildMemberStructure,
	GuildRoleStructure,
	GuildStructure,
	InteractionGuildMemberStructure,
	UserStructure,
	WebhookMessageStructure,
} from '../client/transformers';
import type {
	CommandMetadata,
	ExtendContext,
	GlobalMetadata,
	ResolvedRegisteredMiddlewares,
	UsingClient,
} from '../commands';
import type { BaseContext } from '../commands/basecontext';
import type { ComponentInteractionMessageUpdate, MakeRequired, When } from '../common';
import type { RESTGetAPIGuildQuery } from '../types';
import { InteractionResponseContext } from './interactioncontext';

export interface ModalContext extends BaseContext, ExtendContext {}

/**
 * Represents a context for interacting with components in a Discord bot.
 * @template Type - The type of component interaction.
 */
export class ModalContext<
	in M extends keyof ResolvedRegisteredMiddlewares<M> = never,
> extends InteractionResponseContext<ModalSubmitInteraction> {
	/**
	 * Creates a new instance of the ComponentContext class.
	 * @param client - The UsingClient instance.
	 * @param interaction - The component interaction object.
	 */
	constructor(
		readonly client: UsingClient,
		public interaction: ModalSubmitInteraction,
	) {
		super(client, interaction);
	}

	command!: ModalCommand;
	metadata: CommandMetadata<M> = {} as never;
	globalMetadata: GlobalMetadata = {};

	get components() {
		return this.interaction.components;
	}

	get customId() {
		return this.interaction.customId;
	}

	getChannels(customId: string, required: true): ResolvedChannel[];
	getChannels(customId: string, required?: false): ResolvedChannel[] | void;
	getChannels(customId: string, required?: boolean): ResolvedChannel[] | void {
		if (required) return this.interaction.getChannels(customId, true);
		return this.interaction.getChannels(customId);
	}

	getRoles(customId: string, required: true): GuildRoleStructure[];
	getRoles(customId: string, required?: false): GuildRoleStructure[] | void;
	getRoles(customId: string, required?: boolean): GuildRoleStructure[] | void {
		if (required) return this.interaction.getRoles(customId, true);
		return this.interaction.getRoles(customId);
	}

	getUsers(customId: string, required: true): UserStructure[];
	getUsers(customId: string, required?: false): UserStructure[] | void;
	getUsers(customId: string, required?: boolean): UserStructure[] | void {
		if (required) return this.interaction.getUsers(customId, true);
		return this.interaction.getUsers(customId);
	}

	getMentionables(
		customId: string,
		required: true,
	): (UserStructure | GuildRoleStructure | InteractionGuildMemberStructure)[];
	getMentionables(
		customId: string,
		required?: false,
	): (UserStructure | GuildRoleStructure | InteractionGuildMemberStructure)[] | void;
	getMentionables(
		customId: string,
		required?: boolean,
	): (UserStructure | GuildRoleStructure | InteractionGuildMemberStructure)[] | void {
		if (required) return this.interaction.getMentionables(customId, true);
		return this.interaction.getMentionables(customId);
	}

	getRadioValues(customId: string, required: true): string;
	getRadioValues(customId: string, required?: false): string | void;
	getRadioValues(customId: string, required?: boolean): string | void {
		if (required) return this.interaction.getRadioValues(customId, true);
		return this.interaction.getRadioValues(customId);
	}

	getCheckboxValues(customId: string, required: true): string[];
	getCheckboxValues(customId: string, required?: false): string[] | void;
	getCheckboxValues(customId: string, required?: boolean): string[] | void {
		if (required) return this.interaction.getCheckboxValues(customId, true);
		return this.interaction.getCheckboxValues(customId);
	}

	getCheckbox(customId: string, required: true): boolean;
	getCheckbox(customId: string, required?: false): boolean | void;
	getCheckbox(customId: string, required?: boolean): boolean | void {
		if (required) return this.interaction.getCheckbox(customId, true);
		return this.interaction.getCheckbox(customId);
	}

	getColor(customId: string, required: true): number;
	getColor(customId: string, required?: false): number | void;
	getColor(customId: string, required?: boolean): number | void {
		if (required) return this.interaction.getColor(customId, true);
		return this.interaction.getColor(customId);
	}

	getInputValue(customId: string, required: true): string | string[];
	getInputValue(customId: string, required?: false): string | string[] | undefined;
	getInputValue(customId: string, required?: boolean): string | string[] | undefined {
		if (required) return this.interaction.getInputValue(customId, true);
		return this.interaction.getInputValue(customId);
	}

	getFiles(customId: string, required: true): Attachment[];
	getFiles(customId: string, required?: false): Attachment[] | undefined;
	getFiles(customId: string, required?: boolean): Attachment[] | undefined {
		if (required) return this.interaction.getFiles(customId, true);
		return this.interaction.getFiles(customId);
	}

	update<WR extends boolean = false>(
		body: ComponentInteractionMessageUpdate,
		withResponse?: WR,
	): Promise<When<WR, WebhookMessageStructure, undefined>> {
		return this.interaction.update<WR>(body, withResponse);
	}

	deferUpdate(): Promise<undefined> {
		return this.interaction.deferUpdate();
	}

	/**
	 * Gets the guild of the interaction.
	 * @param mode - The mode to fetch the guild.
	 * @returns A promise that resolves to the guild.
	 */
	guild(mode?: 'rest' | 'flow', query?: RESTGetAPIGuildQuery): Promise<GuildStructure<'cached' | 'api'> | undefined>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;
	guild(mode: 'cache' | 'rest' | 'flow' = 'flow', query?: RESTGetAPIGuildQuery) {
		if (!this.guildId)
			return (
				mode === 'cache' ? (this.client.cache.adapter.isAsync ? Promise.resolve() : undefined) : Promise.resolve()
			) as any;
		switch (mode) {
			case 'cache':
				return this.client.cache.guilds?.get(this.guildId);
			default:
				return this.client.guilds.fetch(this.guildId, { force: mode === 'rest', query });
		}
	}

	isModal(): this is ModalContext<M> {
		return true;
	}

	inGuild(): this is GuildModalContext<M> {
		return !!this.guildId;
	}
}

export interface GuildModalContext<in M extends keyof ResolvedRegisteredMiddlewares<M> = never>
	extends Omit<MakeRequired<ModalContext<M>, 'guildId' | 'member'>, 'guild' | 'me'> {
	guild(mode?: 'rest' | 'flow', query?: RESTGetAPIGuildQuery): Promise<GuildStructure<'cached' | 'api'>>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;

	me(mode?: 'rest' | 'flow'): Promise<GuildMemberStructure>;
	me(mode: 'cache'): ReturnCache<GuildMemberStructure | undefined>;
}
