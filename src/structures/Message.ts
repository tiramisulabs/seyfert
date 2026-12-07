import type { ValidAnswerId } from '../api/Routes/channels';
import type { ListenerOptions } from '../builders';
import { Embed } from '../builders/Embed';
import type { ReturnCache } from '../cache';
import {
	type GuildMemberStructure,
	type GuildStructure,
	type MessageStructure,
	type PollStructure,
	Transformers,
	type UserStructure,
	type WebhookMessageStructure,
	type WebhookStructure,
} from '../client/transformers';
import type { UsingClient } from '../commands';
import { SeyfertError } from '../common/it/error';
import { Formatter } from '../common/it/formatter';
import { toCamelCase } from '../common/it/utils';
import type { EmojiResolvable } from '../common/types/resolvables';
import type { ObjectToLower } from '../common/types/util';
import type { MessageCreateBodyRequest, MessageUpdateBodyRequest } from '../common/types/write';
import type { TopLevelComponents } from '../components';
import { componentFactory } from '../components';
import { ContainerComponent } from '../components/Container';
import type {
	APIChannelMention,
	APIEmbed,
	APIGuildMember,
	APIMessage,
	APIUser,
	GatewayMessageCreateDispatchData,
	TextChannelType,
} from '../types';
import type { AllChannels } from './channels';
import { DiscordBase } from './extra/DiscordBase';
import { defineLazyProperties } from './extra/lazy';
import type {
	MessageWebhookMethodEditParams,
	MessageWebhookMethodWriteParams,
	MessageWebhookMethodWriteWaitParams,
} from './Webhook';

const RAW_MESSAGE = Symbol('seyfert.rawMessage');
type BaseMessageInternal = BaseMessage & { [RAW_MESSAGE]?: MessageData };

export type MessageData = APIMessage | GatewayMessageCreateDispatchData;

export interface BaseMessage
	extends DiscordBase,
		ObjectToLower<Omit<MessageData, 'timestamp' | 'author' | 'mentions' | 'components' | 'poll' | 'embeds'>> {
	timestamp?: number;
	guildId?: string;
	channelType?: TextChannelType;
	author: UserStructure;
	member?: GuildMemberStructure;
	components: TopLevelComponents[];
	poll?: PollStructure;
	mentions: {
		roles: string[];
		channels: APIChannelMention[];
		users: (GuildMemberStructure | UserStructure)[];
	};
}
export class BaseMessage extends DiscordBase {
	declare embeds: InMessageEmbed[];

	constructor(client: UsingClient, data: MessageData) {
		super(client, data);
		(this as BaseMessageInternal)[RAW_MESSAGE] = data;
	}

	get user(): UserStructure {
		return this.author;
	}

	createComponentCollector(options?: ListenerOptions) {
		return this.client.components.createComponentCollector(this.id, this.channelId, this.guildId, options);
	}

	get url() {
		return Formatter.messageLink(this.guildId ?? '@me', this.channelId, this.id);
	}

	guild(mode?: 'rest' | 'flow'): Promise<GuildStructure<'cached' | 'api'> | undefined>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;
	guild(mode: 'cache' | 'rest' | 'flow' = 'flow') {
		if (!this.guildId)
			return (
				mode === 'cache' ? (this.client.cache.adapter.isAsync ? Promise.resolve() : undefined) : Promise.resolve()
			) as any;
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

	channel(mode?: 'rest' | 'flow'): Promise<AllChannels>;
	channel(mode: 'cache'): ReturnCache<AllChannels | undefined>;
	channel(mode: 'cache' | 'rest' | 'flow' = 'flow') {
		switch (mode) {
			case 'cache':
				return (
					this.client.cache.channels?.get(this.channelId) ||
					(this.client.cache.adapter.isAsync ? (Promise.resolve() as any) : undefined)
				);
			default:
				return this.client.channels.fetch(this.channelId, mode === 'rest');
		}
	}

	react(emoji: EmojiResolvable) {
		return this.client.reactions.add(this.id, this.channelId, emoji);
	}
}

defineLazyProperties(BaseMessage, {
	timestamp: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		return 'timestamp' in raw && raw.timestamp ? Date.parse(raw.timestamp) : undefined;
	},
	author: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		return ('author' in raw && raw.author ? Transformers.User(message.client, raw.author) : undefined) as UserStructure;
	},
	member: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		return 'member' in raw && raw.member
			? Transformers.GuildMember(message.client, raw.member, raw.author, message.guildId!)
			: undefined;
	},
	mentions: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		let users: (GuildMemberStructure | UserStructure)[];
		if (raw.mentions?.length) {
			const guildId = message.guildId;
			users = guildId
				? raw.mentions.map(m => {
						const memberData = (m as APIUser & { member?: Omit<APIGuildMember, 'user'> }).member;
						if (memberData) {
							return Transformers.GuildMember(message.client, { ...memberData, user: m }, m, guildId);
						}
						return Transformers.User(message.client, m);
					})
				: raw.mentions.map(u => Transformers.User(message.client, u));
		} else {
			users = [];
		}
		return {
			roles: raw.mention_roles ?? [],
			channels: raw.mention_channels ?? [],
			users,
		};
	},
	components: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		return raw.components?.length ? (raw.components.map(componentFactory) as TopLevelComponents[]) : [];
	},
	embeds: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		return raw.embeds.length ? raw.embeds.map(embed => new InMessageEmbed(embed)) : [];
	},
	poll: message => {
		const raw = (message as BaseMessageInternal)[RAW_MESSAGE]!;
		return raw.poll ? Transformers.Poll(message.client, raw.poll, message.channelId, message.id) : undefined;
	},
});

export interface Message
	extends BaseMessage,
		ObjectToLower<Omit<MessageData, 'timestamp' | 'author' | 'mentions' | 'components' | 'poll' | 'embeds'>> {}

export class Message extends BaseMessage {
	constructor(client: UsingClient, data: MessageData) {
		super(client, data);
	}

	fetch(force = false): Promise<MessageStructure> {
		return this.client.messages.fetch(this.id, this.channelId, force);
	}

	reply(body: Omit<MessageCreateBodyRequest, 'message_reference'>, fail = true): Promise<MessageStructure> {
		return this.write({
			...body,
			message_reference: {
				message_id: this.id,
				channel_id: this.channelId,
				guild_id: this.guildId,
				fail_if_not_exists: fail,
			},
		});
	}

	edit(body: MessageUpdateBodyRequest): Promise<MessageStructure> {
		return this.client.messages.edit(this.id, this.channelId, body);
	}

	write(body: MessageCreateBodyRequest): Promise<MessageStructure> {
		return this.client.messages.write(this.channelId, body);
	}

	delete(reason?: string) {
		return this.client.messages.delete(this.id, this.channelId, reason);
	}

	crosspost(reason?: string): Promise<MessageStructure> {
		return this.client.messages.crosspost(this.id, this.channelId, reason);
	}

	endPoll(): Promise<MessageStructure> {
		return this.client.messages.endPoll(this.channelId, this.id);
	}

	async getAnswerVoters(answerId: ValidAnswerId, checkAnswer = false): Promise<UserStructure[]> {
		if (checkAnswer && this.poll && !this.poll.answers.find(answer => answer.answerId === answerId)) {
			throw new SeyfertError('INVALID_ANSWER_ID', { metadata: { detail: 'Invalid answer id' } });
		}
		return this.client.messages.getAnswerVoters(this.channelId, this.id, answerId);
	}
}

export type EditMessageWebhook = Omit<MessageWebhookMethodEditParams, 'messageId'>['body'] &
	Pick<MessageWebhookMethodEditParams, 'query'>;
export type WriteMessageWebhook = MessageWebhookMethodWriteParams['body'] &
	Pick<MessageWebhookMethodWriteParams, 'query'>;
export type WriteMessageWebhookWait = MessageWebhookMethodWriteWaitParams['body'] &
	Pick<MessageWebhookMethodWriteWaitParams, 'query'>;

export class WebhookMessage extends BaseMessage {
	constructor(
		client: UsingClient,
		data: MessageData,
		readonly webhookId: string,
		readonly webhookToken: string,
	) {
		super(client, data);
	}

	fetchWebhook(): Promise<WebhookStructure> {
		return this.client.webhooks.fetch(this.webhookId, this.webhookToken);
	}

	fetch(): Promise<WebhookMessageStructure> {
		return this.client.webhooks.fetchMessage({
			messageId: this.id,
			webhookId: this.webhookId,
			token: this.webhookToken,
			query: this.thread?.id ? { thread_id: this.thread.id } : undefined,
		});
	}

	edit(body: EditMessageWebhook): Promise<WebhookMessageStructure> {
		const { query, ...rest } = body;
		return this.client.webhooks.editMessage(this.webhookId, this.webhookToken, {
			body: rest,
			query,
			messageId: this.id,
		});
	}

	write(body: WriteMessageWebhookWait): Promise<WebhookMessageStructure>;
	write(body: WriteMessageWebhook): Promise<WebhookMessageStructure | null>;
	write(body: WriteMessageWebhook): Promise<WebhookMessageStructure | null> {
		const { query, ...rest } = body;
		return this.client.webhooks.writeMessage(this.webhookId, this.webhookToken, {
			body: rest,
			query,
		});
	}

	delete(reason?: string) {
		return this.client.webhooks.deleteMessage({
			webhookId: this.webhookId,
			token: this.webhookToken,
			messageId: this.id,
			reason,
			query: this.thread?.id ? { thread_id: this.thread.id } : undefined,
		});
	}
}

export class InMessageEmbed {
	constructor(public data: APIEmbed) {}

	get title() {
		return this.data.title;
	}

	get type() {
		return this.data.type;
	}

	get description() {
		return this.data.description;
	}

	get url() {
		return this.data.url;
	}

	get timestamp() {
		return this.data.timestamp;
	}

	get color() {
		return this.data.color;
	}

	get footer() {
		return this.data.footer ? toCamelCase(this.data.footer) : undefined;
	}

	get image() {
		return this.data.image ? toCamelCase(this.data.image) : undefined;
	}

	get thumbnail() {
		return this.data.thumbnail ? toCamelCase(this.data.thumbnail) : undefined;
	}

	get video() {
		return this.data.video ? toCamelCase(this.data.video) : undefined;
	}

	get provider() {
		return this.data.provider;
	}

	get author() {
		return this.data.author ? toCamelCase(this.data.author) : undefined;
	}

	get fields() {
		return this.data.fields;
	}

	/** Components of a website link preview, when present. */
	get components() {
		return this.data.components?.map(component => new ContainerComponent(component));
	}

	/** Flags Discord set on this embed, such as content scanning results. */
	get flags() {
		return this.data.flags;
	}

	toBuilder() {
		return new Embed(this.data);
	}

	toJSON() {
		return { ...this.data };
	}
}
