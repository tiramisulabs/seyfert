import type { CacheFrom, MessageData, ReturnCache } from '../..';
import { type MessageStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIMessage, APIUser } from '../../types';
import { GuildRelatedResource } from './default/guild-related';
import { isDirectMemoryBulkGet, isDirectMemoryGet, readDirectMemory } from './default/read';

function joinMessagesAndUsers(
	client: UsingClient,
	messages: APIMessageResource[],
	users: APIUser[],
): MessageStructure[] {
	if (!users.length) return [];
	const userMap = new Map<string, APIUser>();
	for (let i = 0; i < users.length; i++) {
		const user = users[i]!;
		userMap.set(user.id, user);
	}
	const result: MessageStructure[] = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		const user = message.user_id ? userMap.get(message.user_id) : undefined;
		if (user) result.push(Transformers.Message(client, { ...message, author: user }));
	}
	return result;
}

function hydrateMessages(resource: Messages, messages: APIMessageResource[]): ReturnCache<MessageStructure[]> {
	const len = messages.length;
	const usersResource = resource.client.cache.users;
	if (!len || !usersResource) return [] as ReturnCache<MessageStructure[]>;

	const adapter = resource.adapter;
	const userNs = usersResource.namespace;
	if (isDirectMemoryBulkGet(adapter) && userNs.indexOf('.') === -1) {
		const userBucket = adapter.buckets.get(userNs);
		if (!userBucket) return [] as ReturnCache<MessageStructure[]>;
		const options = adapter.options;
		const client = resource.client;
		const result: MessageStructure[] = [];
		for (let i = 0; i < len; i++) {
			const message = messages[i]!;
			const userId = message.user_id;
			if (!userId) continue;
			const rawUser = userBucket.get(userId);
			if (rawUser !== undefined || userBucket.has(userId)) {
				const user = options.decode(rawUser!) as APIUser | null | undefined;
				if (user) result.push(Transformers.Message(client, { ...message, author: user }));
			}
		}
		return result as ReturnCache<MessageStructure[]>;
	}

	const seen = new Set<string>();
	const hashes: string[] = [];
	for (let i = 0; i < len; i++) {
		const userId = messages[i]!.user_id;
		if (userId && !seen.has(userId)) {
			seen.add(userId);
			hashes.push(usersResource.hashId(userId));
		}
	}
	if (!hashes.length) return [] as ReturnCache<MessageStructure[]>;

	const rawUsers = adapter.bulkGet(hashes) as APIUser[] | Promise<APIUser[]>;
	if (rawUsers instanceof Promise) {
		return rawUsers.then(users => joinMessagesAndUsers(resource.client, messages, users)) as never;
	}
	return joinMessagesAndUsers(resource.client, messages, rawUsers) as ReturnCache<MessageStructure[]>;
}

export class Messages extends GuildRelatedResource<any, MessageData> {
	namespace = 'message';

	override parse(data: any, _key: string, _channel_id: string) {
		const { author, member, ...rest } = data;
		if (author?.id) rest.user_id = author.id;

		return rest;
	}

	override get(id: string): ReturnCache<MessageStructure | undefined> {
		const raw = super.get(id) as APIMessageResource | undefined | Promise<APIMessageResource | undefined>;
		if (raw instanceof Promise) {
			return raw.then(rawMessage => {
				const usersResource = this.cache.users;
				if (!usersResource || !rawMessage?.user_id) return undefined;
				const rawUser = this.cache.adapter.get(usersResource.hashId(rawMessage.user_id)) as
					| APIUser
					| undefined
					| Promise<APIUser | undefined>;
				if (rawUser instanceof Promise) {
					return rawUser.then(user =>
						user ? Transformers.Message(this.client, { ...rawMessage, author: user }) : undefined,
					);
				}
				return rawUser ? Transformers.Message(this.client, { ...rawMessage, author: rawUser }) : undefined;
			}) as never;
		}
		const usersResource = this.cache.users;
		if (!usersResource || !raw?.user_id) return undefined as ReturnCache<MessageStructure | undefined>;
		const adapter = this.cache.adapter;
		const userNs = usersResource.namespace;
		const rawUser = (
			isDirectMemoryGet(adapter) && userNs.indexOf('.') === -1
				? readDirectMemory(adapter, userNs, raw.user_id)
				: adapter.get(usersResource.hashId(raw.user_id))
		) as APIUser | undefined | Promise<APIUser | undefined>;
		if (rawUser instanceof Promise) {
			return rawUser.then(user =>
				user ? Transformers.Message(this.client, { ...raw, author: user }) : undefined,
			) as never;
		}
		return (rawUser ? Transformers.Message(this.client, { ...raw, author: rawUser }) : undefined) as ReturnCache<
			MessageStructure | undefined
		>;
	}

	raw(id: string): ReturnCache<APIMessageResource | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<MessageStructure[]> {
		const raw = super.bulk(ids) as APIMessageResource[] | Promise<APIMessageResource[]>;
		if (raw instanceof Promise) {
			return raw.then(messages => hydrateMessages(this, messages)) as never;
		}
		return hydrateMessages(this, raw);
	}

	bulkRaw(ids: string[]): ReturnCache<APIMessageResource[]> {
		return super.bulk(ids);
	}

	override values(channel: '*' | (string & {})): ReturnCache<MessageStructure[]> {
		const raw = super.values(channel) as APIMessageResource[] | Promise<APIMessageResource[]>;
		if (raw instanceof Promise) {
			return raw.then(messages => hydrateMessages(this, messages)) as never;
		}
		return hydrateMessages(this, raw);
	}

	valuesRaw(channel: string): ReturnCache<APIMessageResource[]> {
		return super.values(channel);
	}

	keys(channel: '*' | (string & {})) {
		return super.keys(channel);
	}

	private _buildCacheEntries(from: CacheFrom, keys: [string, any][], channelId: string) {
		return keys.map(([id, value]) => [from, 'messages', value, id, channelId] as const);
	}

	override async set(from: CacheFrom, messageId: string, channelId: string, data: any): Promise<void>;
	override async set(from: CacheFrom, messageDataArray: [string, any][], channelId: string): Promise<void>;
	override async set(from: CacheFrom, __keys: string | [string, any][], channelId: string, data?: any) {
		const keys: [string, any][] = Array.isArray(__keys) ? __keys : [[__keys, data]];
		await this.cache.bulkSet(this._buildCacheEntries(from, keys, channelId));
	}

	override async patch(from: CacheFrom, messageId: string, channelId: string, data: any): Promise<void>;
	override async patch(from: CacheFrom, messageDataArray: [string, any][], channelId: string): Promise<void>;
	override async patch(from: CacheFrom, __keys: string | [string, any][], channelId: string, data?: any) {
		const keys: [string, any][] = Array.isArray(__keys) ? __keys : [[__keys, data]];
		await this.cache.bulkPatch(this._buildCacheEntries(from, keys, channelId));
	}
}

export type APIMessageResource = Omit<APIMessage, 'author' | 'member'> & { user_id?: string };
