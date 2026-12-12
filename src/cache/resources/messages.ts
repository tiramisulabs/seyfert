import type { AdapterEntry, CacheFrom, MessageData, ReturnCache } from '../..';
import { type MessageStructure, Transformers } from '../../client/transformers';
import { fakePromise } from '../../common/it/fake-promise';
import type { APIMessage, APIUser } from '../../types';
import { GuildRelatedResource } from './default/guild-related';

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
		return fakePromise(super.get(id) as APIMessageResource | undefined).then(rawMessage => {
			return this.cache.users && rawMessage?.user_id
				? fakePromise(this.cache.adapter.get(this.cache.users.hashId(rawMessage.user_id)) as APIUser | undefined).then(
						user => {
							return user ? Transformers.Message(this.client, { ...rawMessage, author: user }) : undefined;
						},
					)
				: undefined;
		});
	}

	raw(id: string): ReturnCache<APIMessageResource | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<MessageStructure[]> {
		return fakePromise(super.bulk(ids) as APIMessageResource[]).then(messages => {
			const hashes: (string | undefined)[] = this.cache.users
				? messages.map(x => (x.user_id ? this.cache.users?.hashId(x.user_id) : undefined))
				: [];
			return fakePromise(this.cache.adapter.bulkGet(hashes.filter(x => x !== undefined)) as APIUser[]).then(users => {
				const userMap = new Map<string, APIUser>();
				for (const user of users) userMap.set(user.id, user);
				const result: MessageStructure[] = [];
				for (const message of messages) {
					const user = message.user_id ? userMap.get(message.user_id) : undefined;
					if (user) result.push(Transformers.Message(this.client, { ...message, author: user }));
				}
				return result;
			});
		});
	}

	bulkRaw(ids: string[]): ReturnCache<APIMessageResource[]> {
		return super.bulk(ids);
	}

	override values(channel: '*' | (string & {})): ReturnCache<MessageStructure[]> {
		return fakePromise(super.values(channel) as APIMessageResource[]).then(messages => {
			const hashes: (string | undefined)[] = this.cache.users
				? messages.map(x => (x.user_id ? this.cache.users?.hashId(x.user_id) : undefined))
				: [];
			return fakePromise(this.cache.adapter.bulkGet(hashes.filter(x => x !== undefined)) as APIUser[]).then(users => {
				const userMap = new Map<string, APIUser>();
				for (const user of users) userMap.set(user.id, user);
				const result: MessageStructure[] = [];
				for (const message of messages) {
					const user = message.user_id ? userMap.get(message.user_id) : undefined;
					if (user) result.push(Transformers.Message(this.client, { ...message, author: user }));
				}
				return result;
			});
		});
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
