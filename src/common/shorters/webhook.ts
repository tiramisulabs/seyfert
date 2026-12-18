import { resolveFiles } from '../../builders';
import { Transformers, type WebhookMessageStructure, type WebhookStructure } from '../../client/transformers';
import {
	MessagesMethods,
	type MessageWebhookMethodEditParams,
	type MessageWebhookMethodWriteParams,
	type MessageWebhookMethodWriteWaitParams,
} from '../../structures';
import type {
	APIWebhook,
	RESTPatchAPIWebhookJSONBody,
	RESTPatchAPIWebhookWithTokenJSONBody,
	RESTPostAPIChannelWebhookJSONBody,
	RESTPostAPIWebhookWithTokenJSONBody,
	RESTPostAPIWebhookWithTokenQuery,
} from '../../types';
import type { MakeRequired, OmitInsert } from '../types/util';
import { BaseShorter } from './base';

export class WebhookShorter extends BaseShorter {
	/**
	 * Creates a webhook in a channel.
	 * @param channelId The ID of the channel.
	 * @param body The data for creating the webhook.
	 * @param reason The reason for creating the webhook.
	 * @returns A Promise that resolves to the created webhook.
	 */
	async create(channelId: string, body: RESTPostAPIChannelWebhookJSONBody, reason?: string): Promise<WebhookStructure> {
		const webhook = await this.client.proxy.channels(channelId).webhooks.post({
			body,
			reason,
		});
		return Transformers.Webhook(this.client, webhook);
	}
	/**
	 * Deletes a webhook.
	 * @param webhookId The ID of the webhook.
	 * @param options The optional parameters including token and reason.
	 * @returns A Promise that resolves when the webhook is deleted.
	 */
	delete(webhookId: string, options: WebhookShorterOptionalParams) {
		if (options.token) {
			return this.client.proxy.webhooks(webhookId)(options.token).delete({ reason: options.reason, auth: false });
		}
		return this.client.proxy.webhooks(webhookId).delete({ reason: options.reason });
	}

	/**
	 * Edits a webhook.
	 * @param webhookId The ID of the webhook.
	 * @param body The data to update the webhook with.
	 * @param options The optional parameters including token and reason.
	 * @returns A Promise that resolves when the webhook is edited.
	 */
	edit(
		webhookId: string,
		body: RESTPatchAPIWebhookWithTokenJSONBody | RESTPatchAPIWebhookJSONBody,
		options: WebhookShorterOptionalParams,
	): Promise<WebhookStructure> {
		if (options.token) {
			return this.client.proxy
				.webhooks(webhookId)(options.token)
				.patch({ body, reason: options.reason, auth: false })
				.then(webhook => Transformers.Webhook(this.client, webhook));
		}
		return this.client.proxy
			.webhooks(webhookId)
			.patch({ body, reason: options.reason })
			.then(webhook => Transformers.Webhook(this.client, webhook));
	}

	/**
	 * Fetches a webhook.
	 * @param webhookId The ID of the webhook.
	 * @param token The token of the webhook (optional).
	 * @returns A Promise that resolves to the fetched webhook.
	 */
	async fetch(webhookId: string, token?: string): Promise<WebhookStructure> {
		let webhook: APIWebhook;
		if (token) {
			webhook = await this.client.proxy.webhooks(webhookId)(token).get({ auth: false });
		} else {
			webhook = await this.client.proxy.webhooks(webhookId).get();
		}
		return Transformers.Webhook(this.client, webhook);
	}

	/**
	 * Writes a message using the webhook.
	 * @param webhookId The ID of the webhook.
	 * @param token The token of the webhook.
	 * @param data The data for writing the message.
	 * @returns A Promise that resolves to the written message.
	 */
	writeMessage(
		webhookId: string,
		token: string,
		payload: MessageWebhookMethodWriteWaitParams,
	): Promise<WebhookMessageStructure>;
	writeMessage(
		webhookId: string,
		token: string,
		payload: MessageWebhookMethodWriteParams,
	): Promise<WebhookMessageStructure | null>;
	async writeMessage(
		webhookId: string,
		token: string,
		{ body: data, ...payload }: MessageWebhookMethodWriteParams,
	): Promise<WebhookMessageStructure | null> {
		const { files, ...body } = data;
		const parsedFiles = files ? await resolveFiles(files) : undefined;
		const transformedBody = MessagesMethods.transformMessageBody<RESTPostAPIWebhookWithTokenJSONBody>(
			body,
			files,
			this.client,
		);
		return this.client.proxy
			.webhooks(webhookId)(token)
			.post({ ...payload, auth: false, files: parsedFiles, body: transformedBody })
			.then(m => (m?.id ? Transformers.WebhookMessage(this.client, m, webhookId, token) : null));
	}

	/**
	 * Edits a message sent by the webhook.
	 * @param webhookId The ID of the webhook.
	 * @param token The token of the webhook.
	 * @param messageId The ID of the message to edit.
	 * @param data The data for editing the message.
	 * @returns A Promise that resolves to the edited message.
	 */
	async editMessage(
		webhookId: string,
		token: string,
		{ messageId, body: data, ...json }: MessageWebhookMethodEditParams,
	): Promise<WebhookMessageStructure> {
		const { files, ...body } = data;
		const parsedFiles = files ? await resolveFiles(files) : undefined;
		const transformedBody = MessagesMethods.transformMessageBody<RESTPostAPIWebhookWithTokenJSONBody>(
			body,
			files,
			this.client,
		);
		return this.client.proxy
			.webhooks(webhookId)(token)
			.messages(messageId)
			.patch({ ...json, auth: false, files: parsedFiles, body: transformedBody })
			.then(m => Transformers.WebhookMessage(this.client, m, webhookId, token));
	}

	/**
	 * Deletes a message sent by the webhook.
	 * @param webhookId The ID of the webhook.
	 * @param token The token of the webhook.
	 * @param messageId The ID of the message to delete.
	 * @param reason The reason for deleting the message.
	 * @returns A Promise that resolves when the message is deleted.
	 */
	deleteMessage(payload: WebhookShorterMessageDeleteParams) {
		return this.client.proxy
			.webhooks(payload.webhookId)(payload.token)
			.messages(payload.messageId)
			.delete({ reason: payload.reason, query: payload.query, auth: false });
	}

	/**
	 * Fetches a message sent by the webhook.
	 * @param webhookId The ID of the webhook.
	 * @param token The token of the webhook.
	 * @param messageId The ID of the message to fetch.
	 * @param threadId The ID of the thread the message belongs to.
	 * @returns A Promise that resolves to the fetched message
	 */
	async fetchMessage(payload: WebhookShorterMessageFetchParams): Promise<WebhookMessageStructure> {
		const message = await this.client.proxy
			.webhooks(payload.webhookId)(payload.token)
			.messages(payload.messageId)
			.get({ auth: false, query: payload.query });
		return Transformers.WebhookMessage(this.client, message, payload.webhookId, payload.token);
	}

	async listFromGuild(guildId: string): Promise<WebhookStructure[]> {
		const webhooks = await this.client.proxy.guilds(guildId).webhooks.get();
		return webhooks.map(webhook => Transformers.Webhook(this.client, webhook));
	}

	async listFromChannel(channelId: string): Promise<WebhookStructure[]> {
		const webhooks = await this.client.proxy.channels(channelId).webhooks.get();
		return webhooks.map(webhook => Transformers.Webhook(this.client, webhook));
	}
}

export type WebhookShorterOptionalParams = Partial<{ token: string; reason: string }>;

export interface WebhookShorterMessageParameters {
	webhookId: string;
	token: string;
	messageId?: string;
	reason?: string;
}

export type WebhookShorterMessageParams<
	Query extends keyof RESTPostAPIWebhookWithTokenQuery = never,
	R extends keyof WebhookShorterMessageParameters = never,
> = OmitInsert<
	WebhookShorterMessageParameters,
	R,
	MakeRequired<WebhookShorterMessageParameters, R> &
		(Query extends never ? {} : { query?: Pick<RESTPostAPIWebhookWithTokenQuery, Query> })
>;

export type WebhookShorterMessageDeleteParams = WebhookShorterMessageParams<'thread_id', 'messageId'>;

export type WebhookShorterMessageFetchParams = Omit<WebhookShorterMessageParams<'thread_id', 'messageId'>, 'reason'>;
