import type { ReturnCache } from '../cache';
import {
	type AnonymousGuildStructure,
	type GuildStructure,
	Transformers,
	type UserStructure,
	type WebhookMessageStructure,
	type WebhookStructure,
} from '../client/transformers';
import type { UsingClient } from '../commands';
import type {
	ImageOptions,
	MessageWebhookCreateBodyRequest,
	MessageWebhookPayload,
	MessageWebhookUpdateBodyRequest,
	MethodContext,
	ObjectToLower,
	WebhookShorterMessageDeleteParams,
	WebhookShorterMessageFetchParams,
} from '../common';
/**
 * Represents a Discord webhook.
 */
import type {
	APIWebhook,
	RESTPatchAPIWebhookJSONBody,
	RESTPatchAPIWebhookWithTokenJSONBody,
	RESTPatchAPIWebhookWithTokenMessageQuery,
	RESTPostAPIWebhookWithTokenQuery,
} from '../types';
import type { AllChannels } from './channels';
import { DiscordBase } from './extra/DiscordBase';
import { defineLazyProperties } from './extra/lazy';

const RAW_WEBHOOK = Symbol('seyfert.rawWebhook');
type WebhookInternal = Webhook & { [RAW_WEBHOOK]?: APIWebhook };

export interface Webhook extends DiscordBase, ObjectToLower<Omit<APIWebhook, 'user' | 'source_guild'>> {}

/**
 * Represents a Discord webhook.
 */
export class Webhook extends DiscordBase {
	/** The user associated with the webhook, if applicable. */
	declare user?: UserStructure;
	/** The source guild of the webhook, if applicable. */
	declare sourceGuild?: Partial<AnonymousGuildStructure>;
	/** Methods related to interacting with messages through the webhook. */
	declare messages: ReturnType<typeof Webhook.messages>;
	/**
	 * Constructs a new Webhook instance.
	 * @param client The Discord client instance.
	 * @param data The data representing the webhook.
	 */
	constructor(client: UsingClient, data: APIWebhook) {
		super(client, data);
		if (data.user || data.source_guild) (this as WebhookInternal)[RAW_WEBHOOK] = data;
	}

	/**
	 * Fetches the guild associated with the webhook.
	 * @param force Whether to force fetching the guild even if it's already cached.
	 * @returns A promise that resolves to the guild associated with the webhook, or undefined if not applicable.
	 */
	guild(mode?: 'rest' | 'flow'): Promise<GuildStructure<'cached' | 'api'> | undefined>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;
	guild(mode: 'cache' | 'rest' | 'flow' = 'flow') {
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

	/**
	 * Fetches the channel associated with the webhook.
	 * @param force Whether to force fetching the channel even if it's already cached.
	 * @returns A promise that resolves to the channel associated with the webhook, or undefined if not applicable.
	 */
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

	/**
	 * Retrieves the avatar URL of the webhook.
	 * @param options The image options for the avatar.
	 * @returns The avatar URL of the webhook, or null if no avatar is set.
	 */
	avatarURL(options?: ImageOptions): string | null {
		if (!this.avatar) {
			return null;
		}

		return this.rest.cdn.avatars(this.id).get(this.avatar, options);
	}

	/**
	 * Fetches the webhook data from the Discord API.
	 * @returns A promise that resolves to the fetched webhook data.
	 */
	fetch(): Promise<WebhookStructure> {
		return this.client.webhooks.fetch(this.id, this.token);
	}

	/**
	 * Edits the webhook.
	 * @param body The new webhook data.
	 * @param reason The reason for editing the webhook.
	 * @returns A promise that resolves when the webhook is successfully edited.
	 */
	edit(
		body: RESTPatchAPIWebhookJSONBody | RESTPatchAPIWebhookWithTokenJSONBody,
		reason?: string,
	): Promise<WebhookStructure> {
		return this.client.webhooks.edit(this.id, body, { reason, token: this.token });
	}

	/**
	 * Deletes the webhook.
	 * @param reason The reason for deleting the webhook.
	 * @returns A promise that resolves when the webhook is successfully deleted.
	 */
	delete(reason?: string) {
		return this.client.webhooks.delete(this.id, { token: this.token, reason });
	}

	/**
	 * Static methods related to interacting with messages through webhooks.
	 */
	static messages({ client, webhookId, webhookToken }: MethodContext<{ webhookId: string; webhookToken: string }>) {
		function write(payload: MessageWebhookMethodWriteWaitParams): Promise<WebhookMessageStructure>;
		function write(payload: MessageWebhookMethodWriteParams): Promise<WebhookMessageStructure | null>;
		function write(payload: MessageWebhookMethodWriteParams): Promise<WebhookMessageStructure | null> {
			return client.webhooks.writeMessage(webhookId, webhookToken, payload);
		}

		return {
			/** Writes a message through the webhook. */
			write,
			/** Edits a message sent through the webhook. */
			edit: (payload: MessageWebhookMethodEditParams): Promise<WebhookMessageStructure> =>
				client.webhooks.editMessage(webhookId, webhookToken, payload),
			/** Deletes a message sent through the webhook. */
			delete: (payload: MessageWebhookMethodDeleteParams) =>
				client.webhooks.deleteMessage({
					...payload,
					token: webhookToken,
					webhookId,
				}),
			fetch: (payload: MessageWebhookMethodFetchParams): Promise<WebhookMessageStructure> =>
				client.webhooks.fetchMessage({
					...payload,
					token: webhookToken,
					webhookId,
				}),
		};
	}

	/**
	 * Static methods related to managing webhooks.
	 */
	static methods({ client, webhookId, webhookToken }: MethodContext<{ webhookId: string; webhookToken?: string }>) {
		return {
			/** Deletes the webhook. */
			delete: (reason?: string) => client.webhooks.delete(webhookId, { reason, token: webhookToken }),
			/** Edits the webhook. */
			edit: (body: RESTPatchAPIWebhookWithTokenJSONBody | RESTPatchAPIWebhookJSONBody, reason?: string) =>
				client.webhooks.edit(webhookId, body, { token: webhookToken, reason }),
			/** Fetches the webhook data from the Discord API. */
			fetch: () => client.webhooks.fetch(webhookId, webhookToken),
		};
	}
}

defineLazyProperties(Webhook, {
	user: webhook => {
		const raw = (webhook as WebhookInternal)[RAW_WEBHOOK]?.user;
		return raw ? Transformers.User(webhook.client, raw) : undefined;
	},
	sourceGuild: webhook => {
		const raw = (webhook as WebhookInternal)[RAW_WEBHOOK]?.source_guild;
		return raw ? Transformers.AnonymousGuild(webhook.client, raw) : undefined;
	},
	messages: webhook =>
		Webhook.messages({ client: webhook.client, webhookId: webhook.id, webhookToken: webhook.token! }),
});

/** Type definition for parameters of editing a message through a webhook. */
export type MessageWebhookMethodEditParams = MessageWebhookPayload<
	MessageWebhookUpdateBodyRequest,
	{ messageId: string; query?: RESTPatchAPIWebhookWithTokenMessageQuery }
>;
/** Type definition for parameters of writing a message through a webhook. */
export type MessageWebhookMethodWriteParams = MessageWebhookPayload<
	MessageWebhookCreateBodyRequest,
	{ query?: RESTPostAPIWebhookWithTokenQuery }
>;
export type MessageWebhookMethodWriteWaitParams = MessageWebhookPayload<
	MessageWebhookCreateBodyRequest,
	{ query: RESTPostAPIWebhookWithTokenQuery & { wait: true } }
>;

export type MessageWebhookMethodDeleteParams = Omit<WebhookShorterMessageDeleteParams, 'token' | 'webhookId'>;

export type MessageWebhookMethodFetchParams = Omit<WebhookShorterMessageFetchParams, 'token' | 'webhookId'>;
