import type { AdapterEntry, CacheFrom, MessageData, ReturnCache } from '../..';
import { type MessageStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIMessage, APIUser } from '../../types';
import { bucketKeyOf } from '../adapters/shared';
import { GuildRelatedResource } from './default/guild-related';
import { isDirectMemoryBulkGet, isDirectMemoryGet, mapRead, usesDefaultKeys } from './default/read';
import { Users } from './users';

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

function hydrateMessages(messages: APIMessageResource[], resource: Messages): ReturnCache<MessageStructure[]> {
	const len = messages.length;
	const usersResource = resource.client.cache.users;
	if (!len || !usersResource) return [] as ReturnCache<MessageStructure[]>;

	const adapter = resource.adapter;
	const userNs = usersResource.namespace;
	if (isDirectMemoryBulkGet(adapter) && usesDefaultKeys(usersResource, 'hashId', Users.prototype.hashId)) {
		const client = resource.client;
		const result: MessageStructure[] = [];
		for (let i = 0; i < len; i++) {
			const message = messages[i]!;
			const userId = message.user_id;
			if (!userId) continue;
			const user = adapter.readEntry(userNs, bucketKeyOf(userNs, userId)) as APIUser | null | undefined;
			if (user) result.push(Transformers.Message(client, { ...message, author: user }));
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

	return mapRead(adapter.bulkGet(hashes) as APIUser[], users => joinMessagesAndUsers(resource.client, messages, users));
}

function messageWithAuthor(raw: APIMessageResource | undefined, resource: Messages) {
	const usersResource = resource.client.cache.users;
	const userId = raw?.user_id;
	if (!usersResource || !userId) return undefined;
	const adapter = resource.adapter;
	const userNs = usersResource.namespace;
	const rawUser = (
		isDirectMemoryGet(adapter) && usesDefaultKeys(usersResource, 'hashId', Users.prototype.hashId)
			? adapter.readEntry(userNs, bucketKeyOf(userNs, userId))
			: adapter.get(usersResource.hashId(userId))
	) as APIUser | undefined;
	return mapRead(rawUser, user => (user ? Transformers.Message(resource.client, { ...raw, author: user }) : undefined));
}

export class Messages extends GuildRelatedResource<any, MessageData> {
	namespace = 'message';
	private readonly pendingAuthors = new Set<Map<string, Promise<APIUser[]>>>();

	/** @internal Read the message and its author as they were before the update. */
	async getForUpdate(id: string, authorId?: string): Promise<MessageStructure | undefined> {
		const users = this.cache.users;
		if (!users) return;
		if (!this.adapter.isAsync) return this.get(id);
		if (authorId) {
			const [raw, author] = await Promise.all([this.raw(id), users.raw(authorId)]);
			if (raw?.user_id === authorId && author) return Transformers.Message(this.client, { ...raw, author });
			return;
		}

		// A partial update can omit the author. Until the message read reveals its id, keep the first pre-write
		// version of each user touched by a concurrent packet, without delaying that packet's cache writes.
		const snapshots = new Map<string, Promise<APIUser[]>>();
		this.pendingAuthors.add(snapshots);
		let raw: APIMessageResource | undefined;
		try {
			raw = await this.raw(id);
		} finally {
			this.pendingAuthors.delete(snapshots);
		}
		const userId = raw?.user_id;
		if (!raw || !userId) return;
		const saved = snapshots.get(userId);
		const author = saved ? (await saved).find(user => user.id === userId) : await users.raw(userId);
		return author ? Transformers.Message(this.client, { ...raw, author }) : undefined;
	}

	/** @internal Snapshot only users about to change while a partial update is resolving its author id. */
	preserveAuthors(writes: AdapterEntry[] | string) {
		const users = this.cache.users;
		if (!this.pendingAuthors.size || !users) return;
		const ids = new Set<string>();
		if (typeof writes === 'string') ids.add(writes);
		else {
			for (const [, , [namespace, id]] of writes) if (namespace === users.namespace) ids.add(id);
		}
		if (!ids.size) return;
		const saved = (async () => users.bulkRaw([...ids]))();
		// Only the matching message consumes this read. Unrelated users may never be awaited.
		void saved.catch(() => {});
		for (const snapshots of this.pendingAuthors) {
			for (const id of ids) if (!snapshots.has(id)) snapshots.set(id, saved);
		}
	}

	override parse(data: any, _key: string, _channel_id: string) {
		const { author, member, ...rest } = data;
		if (author?.id) rest.user_id = author.id;

		return rest;
	}

	override get(id: string): ReturnCache<MessageStructure | undefined> {
		return mapRead(super.get(id) as APIMessageResource | undefined, messageWithAuthor, this);
	}

	raw(id: string): ReturnCache<APIMessageResource | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<MessageStructure[]> {
		return mapRead(super.bulk(ids) as APIMessageResource[], hydrateMessages, this);
	}

	bulkRaw(ids: string[]): ReturnCache<APIMessageResource[]> {
		return super.bulk(ids);
	}

	override values(channel: '*' | (string & {})): ReturnCache<MessageStructure[]> {
		return mapRead(super.values(channel) as APIMessageResource[], hydrateMessages, this);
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
