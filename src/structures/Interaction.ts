import type { RawFile } from '../api';
import {
	ActionRow,
	Attachment,
	AttachmentBuilder,
	Modal,
	PollBuilder,
	resolveAttachment,
	resolveFiles,
} from '../builders';
import { Label } from '../builders/Label';
import type { ReturnCache } from '../cache';
import {
	type EntitlementStructure,
	type GuildRoleStructure,
	type GuildStructure,
	type InteractionGuildMemberStructure,
	type MessageStructure,
	type OptionResolverStructure,
	Transformers,
	type UserStructure,
	type WebhookMessageStructure,
} from '../client/transformers';
import type { ContextOptionsResolved, UsingClient } from '../commands';
import {
	type ComponentInteractionMessageUpdate,
	type InteractionCreateBodyRequest,
	type InteractionMessageUpdateBodyRequest,
	type MessageCreateBodyRequest,
	type MessageUpdateBodyRequest,
	type MessageWebhookCreateBodyRequest,
	type ModalCreateBodyRequest,
	type ModalCreateOptions,
	type ObjectToLower,
	type OmitInsert,
	type ResolverProps,
	SeyfertError,
	type ToClass,
	toCamelCase,
	type When,
} from '../common';
import { mix } from '../deps/mixer';
import {
	type APIApplicationCommandAutocompleteInteraction,
	type APIApplicationCommandInteraction,
	type APIBaseInteraction,
	type APIChatInputApplicationCommandInteraction,
	type APIChatInputApplicationCommandInteractionData,
	type APICommandAutocompleteInteractionResponseCallbackData,
	type APIEntryPointCommandInteraction,
	type APIInteraction,
	type APIInteractionResponse,
	type APIInteractionResponseChannelMessageWithSource,
	type APIInteractionResponseDeferredChannelMessageWithSource,
	type APIInteractionResponseDeferredMessageUpdate,
	type APIInteractionResponsePong,
	type APIInteractionResponseUpdateMessage,
	type APIMessageApplicationCommandInteraction,
	type APIMessageApplicationCommandInteractionData,
	type APIMessageButtonInteractionData,
	type APIMessageChannelSelectInteractionData,
	type APIMessageComponentInteraction,
	type APIMessageComponentSelectMenuInteraction,
	type APIMessageMentionableSelectInteractionData,
	type APIMessageRoleSelectInteractionData,
	type APIMessageStringSelectInteractionData,
	type APIMessageUserSelectInteractionData,
	type APIModalSubmission,
	type APIModalSubmitInteraction,
	type APIUserApplicationCommandInteraction,
	type APIUserApplicationCommandInteractionData,
	ApplicationCommandType,
	ComponentType,
	type GatewayInteractionCreateDispatchData,
	type InteractionCallbackData,
	type InteractionCallbackResourceActivity,
	InteractionResponseType,
	InteractionType,
	type MessageFlags,
	type ModalSubmitInsideLabelData,
	type RESTPostAPIInteractionCallbackJSONBody,
} from '../types';
import { type AllChannels, channelFrom, type ResolvedChannel } from './';
import { DiscordBase } from './extra/DiscordBase';
import { defineLazyProperties } from './extra/lazy';
import { PermissionsBitField } from './extra/Permissions';

const RAW_INTERACTION = Symbol('seyfert.rawInteraction');
type BaseInteractionInternal = BaseInteraction & { [RAW_INTERACTION]: APIInteraction };

export type ReplyInteractionBody =
	| { type: InteractionResponseType.Modal; data: ModalCreateBodyRequest }
	| {
			type: InteractionResponseType.ChannelMessageWithSource | InteractionResponseType.UpdateMessage;
			data: InteractionCreateBodyRequest | InteractionMessageUpdateBodyRequest | ComponentInteractionMessageUpdate;
	  }
	| { type: InteractionResponseType.LaunchActivity }
	| Exclude<RESTPostAPIInteractionCallbackJSONBody, APIInteractionResponsePong>;

export type __InternalReplyFunction = (_: { body: APIInteractionResponse; files?: RawFile[] }) => Promise<any>;

export interface BaseInteraction
	extends ObjectToLower<
		Omit<
			APIBaseInteraction<InteractionType, any>,
			'user' | 'member' | 'message' | 'channel' | 'type' | 'app_permissions'
		>
	> {}

export class BaseInteraction<
	FromGuild extends boolean = boolean,
	Type extends APIInteraction = APIInteraction,
> extends DiscordBase<Type> {
	declare user: UserStructure;
	declare member: When<FromGuild, InteractionGuildMemberStructure, undefined>;
	declare channel?: AllChannels;
	declare message?: MessageStructure;
	replied?: boolean;
	private _repliedPromise?: Promise<unknown>;
	deferred?: boolean;
	declare appPermissions: PermissionsBitField;
	declare entitlements: EntitlementStructure[];

	constructor(
		readonly client: UsingClient,
		interaction: Type,
		protected __reply?: __InternalReplyFunction,
	) {
		super(client, interaction);
		(this as unknown as BaseInteractionInternal)[RAW_INTERACTION] = interaction;
	}

	static transformBodyRequest(
		body: ReplyInteractionBody,
		files: ResolverProps['files'],
		self: UsingClient,
	): APIInteractionResponse {
		switch (body.type) {
			case InteractionResponseType.ApplicationCommandAutocompleteResult:
			case InteractionResponseType.DeferredMessageUpdate:
			case InteractionResponseType.DeferredChannelMessageWithSource:
				return body;
			case InteractionResponseType.ChannelMessageWithSource:
			case InteractionResponseType.UpdateMessage: {
				//@ts-expect-error
				return {
					type: body.type,
					// @ts-expect-error
					data: BaseInteraction.transformBody(body.data ?? {}, files, self),
				};
			}
			case InteractionResponseType.Modal:
				return {
					type: body.type,
					data:
						body.data instanceof Modal
							? body.data.toJSON()
							: {
									...body.data,
									components: body.data?.components
										? body.data.components.map(x => (x instanceof Label ? x.toJSON() : x))
										: [],
								},
				};
			case InteractionResponseType.LaunchActivity:
				return body;
			default:
				return body;
		}
	}

	static transformBody<T>(
		body:
			| InteractionCreateBodyRequest
			| InteractionMessageUpdateBodyRequest
			| MessageUpdateBodyRequest
			| MessageCreateBodyRequest
			| MessageWebhookCreateBodyRequest,
		files: ResolverProps['files'],
		self: UsingClient,
	) {
		const poll = (body as MessageWebhookCreateBodyRequest).poll;

		const payload = {
			...body,
			allowed_mentions: body.allowed_mentions === undefined ? self.options?.allowedMentions : body.allowed_mentions,
			components: body.components?.map(x => (x instanceof ActionRow ? x.toJSON() : x)),
			embeds: body?.embeds?.map(x => ('toJSON' in x ? x.toJSON() : x)),
			poll: poll ? (poll instanceof PollBuilder ? poll.toJSON() : poll) : undefined,
		};

		if (Array.isArray(body.attachments)) {
			payload.attachments = body.attachments.map((x, i) => {
				if (x instanceof Attachment) {
					return {
						id: x.id ?? i.toString(),
						title: x.title,
						description: x.description,
						filename: x.filename,
						is_spoiler: x.spoiler,
					};
				}
				return {
					id: x.id ?? i.toString(),
					...resolveAttachment(x),
				};
			});
		} else if (files?.length) {
			payload.attachments = files.map((file, i) => {
				if (file instanceof AttachmentBuilder) return { id: i.toString(), ...resolveAttachment(file) };
				if (file instanceof Attachment) {
					return {
						id: i.toString(),
						title: file.title,
						description: file.description,
						filename: file.filename,
						is_spoiler: file.spoiler,
					};
				}
				return { id: i.toString(), filename: file.filename };
			});
		}
		return payload as T;
	}

	private async matchReplied(body: ReplyInteractionBody, withResponse = false) {
		if (this.__reply) {
			//@ts-expect-error
			const { files, ...rest } = body.data ?? {};
			//@ts-expect-error
			const data = body.data instanceof Modal ? body.data : rest;
			const parsedFiles = files ? await resolveFiles(files) : undefined;
			const repliedPromise = this.__reply({
				body: BaseInteraction.transformBodyRequest({ data, type: body.type }, files, this.client),
				files: parsedFiles,
			}).then(() => {
				this.replied = true;
				this._repliedPromise = undefined;
			});
			this._repliedPromise = repliedPromise;
			await repliedPromise;
			return;
		}
		const repliedPromise = this.client.interactions.reply(this.id, this.token, body, withResponse).then(result => {
			this.replied = true;
			this._repliedPromise = undefined;
			return result;
		});
		this._repliedPromise = repliedPromise;
		const result = await repliedPromise;
		return result?.resource?.message
			? Transformers.WebhookMessage(this.client, result.resource.message as any, this.id, this.token)
			: undefined;
	}

	protected async hasRepliedOrAwaitPendingReply() {
		const repliedPromise = this._repliedPromise;
		if (!this.replied && !repliedPromise) return false;
		if (repliedPromise) await repliedPromise;
		return true;
	}

	async reply<WR extends boolean = false>(
		body: ReplyInteractionBody,
		withResponse?: WR,
	): Promise<When<WR, WebhookMessageStructure, undefined>> {
		if (this.replied || this._repliedPromise) {
			throw new SeyfertError('INTERACTION_ALREADY_REPLIED', { metadata: { detail: 'Interaction already replied' } });
		}
		const result = await this.matchReplied(body, withResponse);
		// @ts-expect-error
		if (body.data instanceof Modal) {
			// @ts-expect-error
			if (body.data.__exec) this.client.components.modals.set(this.user.id, (body.data as Modal).__exec);
			else if (this.client.components.modals.has(this.user.id)) this.client.components.modals.delete(this.user.id);
		}
		return result as never;
	}

	deferReply<WR extends boolean = false>(
		flags?: MessageFlags,
		withResponse?: WR,
	): Promise<When<WR, WebhookMessageStructure, undefined>> {
		this.deferred = true;
		return this.reply(
			{
				type: InteractionResponseType.DeferredChannelMessageWithSource,
				data: {
					flags,
				},
			},
			withResponse,
		) as never;
	}

	isButton(): this is ButtonInteraction {
		return false;
	}

	isChannelSelectMenu(): this is ChannelSelectMenuInteraction {
		return false;
	}

	isRoleSelectMenu(): this is RoleSelectMenuInteraction {
		return false;
	}

	isMentionableSelectMenu(): this is MentionableSelectMenuInteraction {
		return false;
	}

	isUserSelectMenu(): this is UserSelectMenuInteraction {
		return false;
	}

	isStringSelectMenu(): this is StringSelectMenuInteraction {
		return false;
	}

	isChatInput(): this is ChatInputCommandInteraction {
		return false;
	}

	isUser(): this is UserCommandInteraction {
		return false;
	}

	isMessage(): this is MessageCommandInteraction {
		return false;
	}

	isAutocomplete(): this is AutocompleteInteraction {
		return false;
	}

	isModal(): this is ModalSubmitInteraction {
		return false;
	}

	isEntryPoint(): this is EntryPointInteraction {
		return false;
	}

	static from(client: UsingClient, gateway: GatewayInteractionCreateDispatchData, __reply?: __InternalReplyFunction) {
		switch (gateway.type) {
			case InteractionType.ApplicationCommandAutocomplete:
				return new AutocompleteInteraction(client, gateway, undefined, __reply);
			case InteractionType.ApplicationCommand:
				switch (gateway.data.type) {
					case ApplicationCommandType.ChatInput:
						return new ChatInputCommandInteraction(
							client,
							gateway as APIChatInputApplicationCommandInteraction,
							__reply,
						);
					case ApplicationCommandType.User:
						return new UserCommandInteraction(client, gateway as APIUserApplicationCommandInteraction, __reply);
					case ApplicationCommandType.Message:
						return new MessageCommandInteraction(client, gateway as APIMessageApplicationCommandInteraction, __reply);
					case ApplicationCommandType.PrimaryEntryPoint:
						return new EntryPointInteraction(client, gateway as APIEntryPointCommandInteraction, __reply);
					default:
						return new BaseInteraction(client, gateway, __reply);
				}
			case InteractionType.MessageComponent:
				switch (gateway.data.component_type) {
					case ComponentType.Button:
						return new ButtonInteraction(client, gateway as APIMessageComponentInteraction, __reply);
					case ComponentType.ChannelSelect:
						return new ChannelSelectMenuInteraction(
							client,
							gateway as APIMessageComponentSelectMenuInteraction,
							__reply,
						);
					case ComponentType.RoleSelect:
						return new RoleSelectMenuInteraction(client, gateway as APIMessageComponentSelectMenuInteraction, __reply);
					case ComponentType.MentionableSelect:
						return new MentionableSelectMenuInteraction(
							client,
							gateway as APIMessageComponentSelectMenuInteraction,
							__reply,
						);
					case ComponentType.UserSelect:
						return new UserSelectMenuInteraction(client, gateway as APIMessageComponentSelectMenuInteraction, __reply);
					case ComponentType.StringSelect:
						return new StringSelectMenuInteraction(
							client,
							gateway as APIMessageComponentSelectMenuInteraction,
							__reply,
						);
					default:
						return new BaseInteraction(client, gateway, __reply);
				}
			case InteractionType.ModalSubmit:
				return new ModalSubmitInteraction(client, gateway);
			default:
				return new BaseInteraction(client, gateway);
		}
	}

	fetchGuild(mode?: 'rest' | 'flow'): Promise<GuildStructure<'cached' | 'api'> | undefined>;
	fetchGuild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;
	fetchGuild(mode: 'cache' | 'rest' | 'flow' = 'flow') {
		if (!this.guildId)
			return mode === 'cache' ? (this.client.cache.adapter.isAsync ? Promise.resolve() : undefined) : Promise.resolve();
		switch (mode) {
			case 'cache':
				return (
					this.client.cache.guilds?.get(this.guildId) ||
					(this.client.cache.adapter.isAsync ? (Promise.resolve() as any) : undefined)
				);
			default:
				return this.client.guilds.fetch(this.guildId, mode === 'rest');
		}
	}
}

defineLazyProperties(BaseInteraction, {
	member: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[RAW_INTERACTION];
		return (
			raw.member
				? Transformers.InteractionGuildMember(interaction.client, raw.member, raw.member.user, raw.guild_id!)
				: undefined
		) as never;
	},
	message: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[RAW_INTERACTION];
		return raw.message ? Transformers.Message(interaction.client, raw.message) : undefined;
	},
	appPermissions: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[RAW_INTERACTION];
		return new PermissionsBitField(raw.app_permissions === '0' ? undefined : BigInt(raw.app_permissions));
	},
	channel: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[RAW_INTERACTION];
		return 'channel' in raw ? channelFrom(raw.channel, interaction.client) : undefined;
	},
	user: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[RAW_INTERACTION];
		return interaction.member?.user ?? Transformers.User(interaction.client, raw.user!);
	},
	entitlements: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[RAW_INTERACTION];
		return raw.entitlements.length ? raw.entitlements.map(e => Transformers.Entitlement(interaction.client, e)) : [];
	},
});

export type AllInteractions =
	| AutocompleteInteraction
	| ChatInputCommandInteraction
	| UserCommandInteraction
	| MessageCommandInteraction
	| ComponentInteraction
	| SelectMenuInteraction
	| ModalSubmitInteraction
	| EntryPointInteraction
	| BaseInteraction;

export interface AutocompleteInteraction<
	FromGuild extends boolean = boolean,
	ValueType extends string | number = string | number,
> extends ObjectToLower<
		Omit<
			APIApplicationCommandAutocompleteInteraction,
			'user' | 'member' | 'type' | 'data' | 'message' | 'channel' | 'app_permissions'
		>
	> {}

export class AutocompleteInteraction<
	FromGuild extends boolean = boolean,
	ValueType extends string | number = string | number,
> extends BaseInteraction<FromGuild, APIApplicationCommandAutocompleteInteraction> {
	declare type: InteractionType.ApplicationCommandAutocomplete;
	declare data: ObjectToLower<APIApplicationCommandAutocompleteInteraction['data']>;
	options: OptionResolverStructure;
	declare entitlements: EntitlementStructure[];
	declare channel: AllChannels;
	constructor(
		client: UsingClient,
		interaction: APIApplicationCommandAutocompleteInteraction,
		resolver?: OptionResolverStructure,
		protected __reply?: __InternalReplyFunction,
	) {
		super(client, interaction);
		this.options =
			resolver ??
			Transformers.OptionResolver(
				client,
				interaction.data.options,
				undefined,
				interaction.guild_id,
				interaction.data.resolved as ContextOptionsResolved,
			);
	}

	getInput() {
		return this.options.getAutocompleteValue() ?? '';
	}

	respond(choices: APICommandAutocompleteInteractionResponseCallbackData<ValueType>['choices']) {
		return super.reply({ data: { choices }, type: InteractionResponseType.ApplicationCommandAutocompleteResult });
	}

	isAutocomplete(): this is AutocompleteInteraction<FromGuild, ValueType> {
		return true;
	}

	/** @intenal */
	async reply(..._args: unknown[]): Promise<any> {
		throw new SeyfertError('CANNOT_USE_REPLY', {
			metadata: { detail: 'Cannot use reply in this interaction' },
		});
	}
}

export class Interaction<
	FromGuild extends boolean = boolean,
	Type extends APIInteraction = APIInteraction,
> extends BaseInteraction<FromGuild, Type> {
	declare channel: AllChannels;
	fetchMessage(messageId: string): Promise<WebhookMessageStructure> {
		return this.client.interactions.fetchResponse(this.token, messageId);
	}

	fetchResponse(): Promise<WebhookMessageStructure> {
		return this.fetchMessage('@original');
	}

	write<FR extends boolean = false>(
		body: InteractionCreateBodyRequest,
		withResponse?: FR,
	): Promise<When<FR, WebhookMessageStructure, void>> {
		return this.reply(
			{
				type: InteractionResponseType.ChannelMessageWithSource,
				data: body,
			},
			withResponse,
		) as never;
	}

	modal(body: ModalCreateBodyRequest, options?: undefined): Promise<undefined>;
	modal(body: ModalCreateBodyRequest, options: ModalCreateOptions): Promise<ModalSubmitInteraction | null>;
	async modal(body: ModalCreateBodyRequest, options?: ModalCreateOptions | undefined) {
		if (options !== undefined && !(body instanceof Modal)) {
			body = new Modal(body);
		}

		if (options === undefined)
			return this.reply({
				type: InteractionResponseType.Modal,
				data: body,
			});

		const promise = new Promise<ModalSubmitInteraction | null>(res => {
			let nodeTimeout: NodeJS.Timeout | undefined;
			// body is always a modal here, so we can safely cast it
			(body as Modal).__exec = (interaction: ModalSubmitInteraction) => {
				res(interaction);
				clearTimeout(nodeTimeout);
			};
			if (options?.waitFor && options?.waitFor > 0) {
				nodeTimeout = setTimeout(() => {
					res(null);
				}, options.waitFor);
			}
		});
		await this.reply({
			type: InteractionResponseType.Modal,
			data: body,
		});
		return promise;
	}

	async editOrReply<FR extends boolean = false>(
		body: InteractionCreateBodyRequest,
		fetchReply?: FR,
	): Promise<When<FR, WebhookMessageStructure, void>>;
	async editOrReply<FR extends true = true>(
		body: InteractionMessageUpdateBodyRequest,
		fetchReply?: FR,
	): Promise<WebhookMessageStructure> {
		if (await this.hasRepliedOrAwaitPendingReply()) {
			const { content, embeds, allowed_mentions, components, files, attachments, poll, flags } = body;
			return this.editResponse({ content, embeds, allowed_mentions, components, files, attachments, poll, flags });
		}
		return this.write(body as InteractionCreateBodyRequest, fetchReply);
	}

	editMessage(messageId: string, body: InteractionMessageUpdateBodyRequest): Promise<WebhookMessageStructure> {
		return this.client.interactions.editMessage(this.token, messageId, body);
	}

	editResponse(body: InteractionMessageUpdateBodyRequest): Promise<WebhookMessageStructure> {
		return this.editMessage('@original', body);
	}

	deleteResponse() {
		return this.deleteMessage('@original');
	}

	deleteMessage(messageId: string) {
		return this.client.interactions.deleteResponse(this.token, messageId);
	}

	followup(body: MessageWebhookCreateBodyRequest): Promise<WebhookMessageStructure> {
		return this.client.interactions.followup(this.token, body);
	}
}

export class ApplicationCommandInteraction<
	FromGuild extends boolean = boolean,
	Type extends APIApplicationCommandInteraction = APIApplicationCommandInteraction,
> extends Interaction<FromGuild, Type> {
	type!: ApplicationCommandType;
	declare channel: AllChannels;
	respond(
		data:
			| APIInteractionResponseChannelMessageWithSource
			| APIInteractionResponseDeferredChannelMessageWithSource
			| APIInteractionResponseDeferredMessageUpdate
			| APIInteractionResponseUpdateMessage,
	) {
		return this.reply(data);
	}
}

/**
 * Seyfert don't support activities, so this interaction is blank
 */
export class EntryPointInteraction<FromGuild extends boolean = boolean> extends ApplicationCommandInteraction<
	FromGuild,
	APIEntryPointCommandInteraction
> {
	declare channel: AllChannels;
	async withResponse(data?: InteractionCreateBodyRequest) {
		let body = { type: InteractionResponseType.LaunchActivity } as const;

		if (data) {
			let { files, ...rest } = data;
			files = files ? await resolveFiles(files) : undefined;
			body = BaseInteraction.transformBody(rest, files, this.client);
		}
		const response = await this.client.proxy
			.interactions(this.id)(this.token)
			.callback.post({
				auth: false,
				body,
				query: { with_response: true },
			});

		const result: Partial<EntryPointWithResponseResult> = {
			interaction: toCamelCase(response.interaction),
		};

		if (response.resource) {
			if (response.resource.type !== InteractionResponseType.LaunchActivity) {
				result.resource = {
					type: response.resource.type,
					message: Transformers.WebhookMessage(this.client, response.resource.message as any, this.id, this.token),
				};
			} else {
				result.resource = {
					type: response.resource.type,
					activityInstance: response.resource.activity_instance!,
				};
			}
		}

		return result as EntryPointWithResponseResult;
	}

	isEntryPoint(): this is EntryPointInteraction {
		return true;
	}
}

export interface EntryPointWithResponseResult {
	interaction: ObjectToLower<InteractionCallbackData>;
	resource?:
		| { type: InteractionResponseType.LaunchActivity; activityInstance: InteractionCallbackResourceActivity }
		| {
				type: Exclude<InteractionResponseType, InteractionResponseType.LaunchActivity>;
				message: WebhookMessageStructure;
		  };
}

export interface ComponentInteraction
	extends ObjectToLower<
		Omit<
			APIMessageComponentInteraction,
			'user' | 'member' | 'type' | 'data' | 'message' | 'channel' | 'app_permissions'
		>
	> {}

export class ComponentInteraction<
	FromGuild extends boolean = boolean,
	Type extends APIMessageComponentInteraction = APIMessageComponentInteraction,
> extends Interaction<FromGuild, Type> {
	declare data: ObjectToLower<APIMessageComponentInteraction['data']>;
	declare channel: AllChannels;
	declare type: InteractionType.MessageComponent;
	declare message: MessageStructure;
	declare entitlements: EntitlementStructure[];

	update(data: ComponentInteractionMessageUpdate) {
		return this.reply({
			type: InteractionResponseType.UpdateMessage,
			data,
		});
	}

	deferUpdate() {
		return this.reply({
			type: InteractionResponseType.DeferredMessageUpdate,
		});
	}

	get customId() {
		return this.data.customId;
	}

	get componentType() {
		return this.data.componentType;
	}
}

export class ButtonInteraction extends ComponentInteraction {
	declare data: ObjectToLower<APIMessageButtonInteractionData>;

	isButton(): this is ButtonInteraction {
		return true;
	}
}

export class SelectMenuInteraction extends ComponentInteraction {
	declare data: ObjectToLower<APIMessageComponentSelectMenuInteraction['data']>;
	declare channel: AllChannels;
	constructor(
		client: UsingClient,
		interaction: APIMessageComponentSelectMenuInteraction,
		protected __reply?: __InternalReplyFunction,
	) {
		super(client, interaction);
	}

	get values() {
		return this.data.values;
	}
}

export class StringSelectMenuInteraction<
	T extends any[] = string[],
> extends (SelectMenuInteraction as unknown as ToClass<
	Omit<SelectMenuInteraction, 'data' | 'isStringSelectMenu'>,
	StringSelectMenuInteraction
>) {
	declare data: OmitInsert<ObjectToLower<APIMessageStringSelectInteractionData>, 'values', { values: T }>;
	declare values: T;
	declare channel: AllChannels;
	isStringSelectMenu(): this is StringSelectMenuInteraction {
		return true;
	}
}

export class ChannelSelectMenuInteraction extends SelectMenuInteraction {
	declare channels: ResolvedChannel[];
	declare channel: AllChannels;

	isChannelSelectMenu(): this is ChannelSelectMenuInteraction {
		return true;
	}
}

defineLazyProperties(ChannelSelectMenuInteraction, {
	channels: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolved = (raw.data as APIMessageChannelSelectInteractionData).resolved;
		const values = interaction.values;
		const out = new Array<ResolvedChannel>(values.length);
		for (let i = 0; i < values.length; i++) {
			out[i] = channelFrom(resolved.channels[values[i]!], interaction.client);
		}
		return out;
	},
});

export class MentionableSelectMenuInteraction extends SelectMenuInteraction {
	declare roles: GuildRoleStructure[];
	declare members: InteractionGuildMemberStructure[];
	declare users: UserStructure[];
	declare channel: AllChannels;

	isMentionableSelectMenu(): this is MentionableSelectMenuInteraction {
		return true;
	}
}

defineLazyProperties(MentionableSelectMenuInteraction, {
	roles: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolvedRoles = (raw.data as APIMessageMentionableSelectInteractionData).resolved.roles;
		if (!resolvedRoles) return [];
		const out: GuildRoleStructure[] = [];
		const values = interaction.values;
		for (let i = 0; i < values.length; i++) {
			const role = resolvedRoles[values[i]!];
			if (role) out.push(Transformers.GuildRole(interaction.client, role, interaction.guildId!));
		}
		return out;
	},
	members: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolved = (raw.data as APIMessageMentionableSelectInteractionData).resolved;
		const resolvedMembers = resolved.members;
		if (!resolvedMembers) return [];
		const resolvedUsers = resolved.users!;
		const out: InteractionGuildMemberStructure[] = [];
		const values = interaction.values;
		for (let i = 0; i < values.length; i++) {
			const id = values[i]!;
			const member = resolvedMembers[id];
			if (member)
				out.push(
					Transformers.InteractionGuildMember(interaction.client, member, resolvedUsers[id]!, interaction.guildId!),
				);
		}
		return out;
	},
	users: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolvedUsers = (raw.data as APIMessageMentionableSelectInteractionData).resolved.users;
		if (!resolvedUsers) return [];
		const out: UserStructure[] = [];
		const values = interaction.values;
		for (let i = 0; i < values.length; i++) {
			const user = resolvedUsers[values[i]!];
			if (user) out.push(Transformers.User(interaction.client, user));
		}
		return out;
	},
});

export class RoleSelectMenuInteraction extends SelectMenuInteraction {
	declare roles: GuildRoleStructure[];
	declare channel: AllChannels;

	isRoleSelectMenu(): this is RoleSelectMenuInteraction {
		return true;
	}
}

defineLazyProperties(RoleSelectMenuInteraction, {
	roles: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolvedRoles = (raw.data as APIMessageRoleSelectInteractionData).resolved.roles;
		const values = interaction.values;
		const out = new Array<GuildRoleStructure>(values.length);
		for (let i = 0; i < values.length; i++) {
			out[i] = Transformers.GuildRole(interaction.client, resolvedRoles[values[i]!], interaction.guildId!);
		}
		return out;
	},
});

export class UserSelectMenuInteraction extends SelectMenuInteraction {
	declare members: InteractionGuildMemberStructure[];
	declare users: UserStructure[];
	declare channel: AllChannels;

	isUserSelectMenu(): this is UserSelectMenuInteraction {
		return true;
	}
}

defineLazyProperties(UserSelectMenuInteraction, {
	users: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolvedUsers = (raw.data as APIMessageUserSelectInteractionData).resolved.users;
		const values = interaction.values;
		const out = new Array<UserStructure>(values.length);
		for (let i = 0; i < values.length; i++) {
			out[i] = Transformers.User(interaction.client, resolvedUsers[values[i]!]);
		}
		return out;
	},
	members: interaction => {
		const raw = (interaction as unknown as BaseInteractionInternal)[
			RAW_INTERACTION
		] as APIMessageComponentSelectMenuInteraction;
		const resolved = (raw.data as APIMessageUserSelectInteractionData).resolved;
		const resolvedMembers = resolved.members;
		if (!resolvedMembers) return [];
		const resolvedUsers = resolved.users;
		const out: InteractionGuildMemberStructure[] = [];
		const values = interaction.values;
		for (let i = 0; i < values.length; i++) {
			const id = values[i]!;
			const member = resolvedMembers[id];
			if (member)
				out.push(
					Transformers.InteractionGuildMember(interaction.client, member, resolvedUsers[id]!, interaction.guildId!),
				);
		}
		return out;
	},
});

export class ChatInputCommandInteraction<FromGuild extends boolean = boolean> extends ApplicationCommandInteraction<
	FromGuild,
	APIChatInputApplicationCommandInteraction
> {
	declare data: ObjectToLower<APIChatInputApplicationCommandInteractionData>;
	declare channel: AllChannels;
	isChatInput(): this is ChatInputCommandInteraction {
		return true;
	}
}

export class UserCommandInteraction<FromGuild extends boolean = boolean> extends ApplicationCommandInteraction<
	FromGuild,
	APIUserApplicationCommandInteraction
> {
	declare type: ApplicationCommandType.User;
	declare data: ObjectToLower<APIUserApplicationCommandInteractionData>;
	declare channel: AllChannels;
	isUser(): this is UserCommandInteraction {
		return true;
	}
}

export class MessageCommandInteraction<FromGuild extends boolean = boolean> extends ApplicationCommandInteraction<
	FromGuild,
	APIMessageApplicationCommandInteraction
> {
	declare type: ApplicationCommandType.Message;
	declare data: ObjectToLower<APIMessageApplicationCommandInteractionData>;
	declare channel: AllChannels;
	isMessage(): this is MessageCommandInteraction {
		return true;
	}
}

export interface ModalSubmitInteraction<FromGuild extends boolean = boolean>
	extends Omit<Interaction<FromGuild, APIModalSubmitInteraction>, 'modal'> {}
@mix(Interaction)
export class ModalSubmitInteraction<FromGuild extends boolean = boolean> extends BaseInteraction<FromGuild> {
	declare data: ObjectToLower<APIModalSubmission>;
	declare channel: AllChannels;
	update<WR extends boolean = false>(
		data: ComponentInteractionMessageUpdate,
		withResponse?: WR,
	): Promise<When<WR, WebhookMessageStructure, undefined>> {
		return this.reply<WR>(
			{
				type: InteractionResponseType.UpdateMessage,
				data,
			},
			withResponse,
		);
	}

	deferUpdate(): Promise<undefined> {
		return this.reply({
			type: InteractionResponseType.DeferredMessageUpdate,
		});
	}

	get customId() {
		return this.data.customId;
	}

	get components() {
		return this.data.components;
	}

	getComponent(customId: string, type?: ComponentType[]): ObjectToLower<ModalSubmitInsideLabelData> | undefined {
		return this.components
			.filter(c => c.type === ComponentType.Label && c.component && (!type?.length || type.includes(c.component.type)))
			.find(c => c.component!.customId === customId)?.component;
	}

	getChannels(customId: string, required: true): ResolvedChannel[];
	getChannels(customId: string, required?: false): ResolvedChannel[] | void;
	getChannels(customId: string, required?: boolean): ResolvedChannel[] | void {
		const component = findModalComponent(
			this,
			customId,
			ComponentType.ChannelSelect,
			required,
			'a channel select menu',
		);
		if (component && 'values' in component) {
			const resolved = this.data.resolved?.channels;
			return component.values.filter(x => resolved?.[x]).map(x => channelFrom(resolved![x], this.client));
		}
	}

	getRoles(customId: string, required: true): GuildRoleStructure[];
	getRoles(customId: string, required?: false): GuildRoleStructure[] | void;
	getRoles(customId: string, required?: boolean): GuildRoleStructure[] | void {
		const component = findModalComponent(this, customId, ComponentType.RoleSelect, required, 'a role select menu');
		if (component && 'values' in component) {
			const resolved = this.data.resolved?.roles;
			return component.values
				.filter(x => resolved?.[x])
				.map(x => Transformers.GuildRole(this.client, resolved![x], this.guildId!));
		}
	}

	getUsers(customId: string, required: true): UserStructure[];
	getUsers(customId: string, required?: false): UserStructure[] | void;
	getUsers(customId: string, required?: boolean): UserStructure[] | void {
		const component = findModalComponent(this, customId, ComponentType.UserSelect, required, 'a user select menu');
		if (component && 'values' in component) {
			const resolved = this.data.resolved?.users;
			return component.values.filter(x => resolved?.[x]).map(x => Transformers.User(this.client, resolved![x]));
		}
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
		const component = findModalComponent(
			this,
			customId,
			ComponentType.MentionableSelect,
			required,
			'a mentionable select menu',
		);
		if (component && 'values' in component) {
			const resolved = this.data.resolved;
			return component.values.map(x => {
				if (resolved?.users?.[x]) return Transformers.User(this.client, resolved!.users[x]);
				if (resolved?.roles?.[x]) return Transformers.GuildRole(this.client, resolved!.roles[x], this.guildId!);
				if (resolved?.members?.[x])
					return Transformers.InteractionGuildMember(
						this.client,
						resolved!.members[x],
						resolved!.users![x]!,
						this.guildId!,
					);
				throw new SeyfertError('INTERNAL_ERROR', {
					metadata: { detail: `Mentionable ${x} not found in resolved data` },
				});
			});
		}
	}

	getRadioValues(customId: string, required: true): string;
	getRadioValues(customId: string, required?: false): string | void;
	getRadioValues(customId: string, required?: boolean): string | void {
		const component = findModalComponent(this, customId, ComponentType.RadioGroup, required, 'a radio group');
		if (component && 'value' in component) {
			return component.value as string;
		}
	}

	/**
	 * For checkbox groups.
	 */
	getCheckboxValues(customId: string, required: true): string[];
	getCheckboxValues(customId: string, required?: false): string[] | void;
	getCheckboxValues(customId: string, required?: boolean): string[] | void {
		const component = findModalComponent(this, customId, ComponentType.CheckboxGroup, required, 'a checkbox group');
		if (component && 'values' in component) {
			return component.values as string[];
		}
	}

	getCheckbox(customId: string, required: true): boolean;
	getCheckbox(customId: string, required?: false): boolean | void;
	getCheckbox(customId: string, required?: boolean): boolean | void {
		const component = findModalComponent(this, customId, ComponentType.Checkbox, required, 'a checkbox');
		if (component && 'value' in component) {
			return !!component.value;
		}
	}

	getInputValue(customId: string, required: true): string | string[];
	getInputValue(customId: string, required?: false): string | string[] | undefined;
	getInputValue(customId: string, required?: boolean): string | string[] | undefined {
		let value: string | string[] | undefined;
		const get = this.getComponent(customId);
		if (get) {
			if ('value' in get) value = get.value as string;
			if ('values' in get) value = get.values;
		}

		if ((!value || value.length === 0) && required)
			throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `${customId} component doesn't have a value` } });
		return value;
	}

	getFiles(customId: string, required: true): Attachment[];
	getFiles(customId: string, required?: false): Attachment[] | undefined;
	getFiles(customId: string, required?: boolean): Attachment[] | undefined {
		const component = this.getComponent(customId, [ComponentType.FileUpload]);
		if (component && 'values' in component) {
			const attachments = this.data.resolved?.attachments;
			if (attachments) {
				return component.values
					.map(x => attachments[x])
					.filter((x): x is (typeof attachments)[string] => !!x)
					.map(x => new Attachment(this.client, { ...x, proxy_url: x.url }));
			}
			if (required)
				throw new SeyfertError('INTERNAL_ERROR', {
					metadata: { detail: `${customId} component doesn't have any files` },
				});
		}
		return undefined;
	}

	isModal(): this is ModalSubmitInteraction {
		return true;
	}
}

/** Finds a labelled modal component of `type`, throwing when it is required and missing. */
function findModalComponent(
	interaction: ModalSubmitInteraction,
	customId: string,
	type: ComponentType,
	required: boolean | undefined,
	kind: string,
) {
	const component = interaction.getComponent(customId, [type]);
	if (!component && required)
		throw new SeyfertError('INTERNAL_ERROR', {
			metadata: { detail: `${customId} component not found or is not ${kind}` },
		});
	return component;
}
