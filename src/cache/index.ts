import type { InternalOptions, UsingClient } from '../commands';
import { type Awaitable, type If, type Logger, SeyfertError } from '../common';
import {
	type APIEmoji,
	type APIInteractionGuildMember,
	type APISticker,
	type APIThreadChannel,
	type APIThreadMember,
	type APIUser,
	ChannelType,
	type GatewayDispatchPayload,
	GatewayIntentBits,
	type GatewayMessageCreateDispatchData,
} from '../types';
import { type Adapter, type AdapterEntry, MemoryAdapter } from './adapters';
import { bucketKeyOf } from './adapters/shared';
import { testCacheAdapter } from './conformance';
import { GuildWriteQueue, type GuildWriteStage } from './guild-write-queue';
import { Bans } from './resources/bans';
import { Channels } from './resources/channels';
import { Emojis } from './resources/emojis';
import { Guilds } from './resources/guilds';
import { Members } from './resources/members';
import { Messages } from './resources/messages';
import { Overwrites } from './resources/overwrites';
import { Presences } from './resources/presence';
import { Roles } from './resources/roles';
import { StageInstances } from './resources/stage-instances';
import { Stickers } from './resources/stickers';
import { Users } from './resources/users';
import { VoiceStates } from './resources/voice-states';
import {
	type CacheStructureResource,
	type CacheStructuresOptions,
	StructureCache,
	structuresEnabled,
} from './structure-cache';

export { BaseResource } from './resources/default/base';
export { GuildBasedResource } from './resources/default/guild-based';
export { GuildRelatedResource } from './resources/default/guild-related';

export type InferAsyncCache = InternalOptions extends { asyncCache: infer P } ? P : false;
export type ReturnCache<T> = If<InferAsyncCache, Promise<T>, T>;

// GuildBased
export type GuildBased = 'members' | 'voiceStates' | 'presences' | 'bans';

// ClientGuildBased
export type GuildRelated = 'emojis' | 'roles' | 'channels' | 'stickers' | 'stageInstances' | 'overwrites' | 'messages';

// ClientBased
export type NonGuildBased = 'users' | 'guilds';

// ClientBased
export type SeyfertBased = 'onPacket';

type ReturnManagers = {
	[K in NonGuildBased | GuildBased | GuildRelated]: NonNullable<Awaited<ReturnType<NonNullable<Cache[K]>['get']>>>;
};

export type BulkGetKey =
	| readonly [
			/* type */
			NonGuildBased | GuildRelated,
			/* source id */
			string,
	  ]
	| readonly [
			/* type */
			GuildBased,
			/* source id */
			string,
			/* guild id */
			string,
	  ];

export type BulkWriteKey =
	| readonly [CacheFrom, NonGuildBased, data: any, id: string]
	| readonly [CacheFrom, GuildBased | GuildRelated, data: any, id: string, guildId: string];

type BulkGetResult<K extends BulkGetKey[0] = BulkGetKey[0]> = Partial<{
	[P in K]: ReturnManagers[P][];
}>;

type PluginCacheResourceContributionLike = {
	name: string;
	record?: { identity: string };
	resource: new (cache: Cache, client: UsingClient) => unknown;
	onPacket?: (event: GatewayDispatchPayload, cache: Cache) => Awaitable<void>;
	sequence: number;
};

export * from './adapters/index';
export type { CacheStructureResource, CacheStructuresOptions } from './structure-cache';

export type CachedEvents =
	| 'READY'
	| 'GUILD_CREATE'
	| 'GUILD_UPDATE'
	| 'GUILD_DELETE'
	| 'CHANNEL_CREATE'
	| 'CHANNEL_UPDATE'
	| 'CHANNEL_DELETE'
	| 'GUILD_ROLE_CREATE'
	| 'GUILD_ROLE_UPDATE'
	| 'GUILD_ROLE_DELETE'
	| 'GUILD_BAN_ADD'
	| 'GUILD_BAN_REMOVE'
	| 'GUILD_EMOJIS_UPDATE'
	| 'GUILD_STICKERS_UPDATE'
	| 'GUILD_MEMBER_ADD'
	| 'GUILD_MEMBER_UPDATE'
	| 'GUILD_MEMBER_REMOVE'
	| 'INTERACTION_CREATE'
	| 'MESSAGE_CREATE'
	| 'MESSAGE_UPDATE'
	| 'MESSAGE_REACTION_ADD'
	| 'TYPING_START'
	| 'PRESENCE_UPDATE'
	| 'THREAD_DELETE'
	| 'THREAD_CREATE'
	| 'THREAD_UPDATE'
	| 'THREAD_LIST_SYNC'
	| 'THREAD_MEMBERS_UPDATE'
	| 'USER_UPDATE'
	| 'VOICE_CHANNEL_STATUS_UPDATE'
	| 'VOICE_STATE_UPDATE'
	| 'STAGE_INSTANCE_CREATE'
	| 'STAGE_INSTANCE_UPDATE'
	| 'STAGE_INSTANCE_DELETE'
	| 'GUILD_MEMBERS_CHUNK';

/** Controls cached list pagination and member prefix search. Omitted keys are enabled; unsupported queries use REST. */
export interface CacheQueries {
	members?: boolean;
	memberSearch?: boolean;
	bans?: boolean;
	guilds?: boolean;
}

/** Overrides the source and cache query policy for one list or member search call. */
export interface CacheListOptions {
	/** Always request Discord, even when cache queries are enabled. */
	force?: boolean;
	/** Evaluate pagination or member prefix search against the cache, overriding the client default. False uses REST for queries. */
	cacheQuery?: boolean;
}

export type DisabledCache = {
	[P in NonGuildBased | GuildBased | GuildRelated | SeyfertBased]?: boolean;
};

export class Cache {
	// non-guild based
	users?: Users;
	guilds?: Guilds;

	// guild based
	members?: Members;
	voiceStates?: VoiceStates;
	presences?: Presences;
	bans?: Bans;

	// guild related
	overwrites?: Overwrites;
	roles?: Roles;
	emojis?: Emojis;
	channels?: Channels;
	stickers?: Stickers;
	stageInstances?: StageInstances;
	messages?: Messages;

	/** Resolved cache query defaults for list shorters and member search. */
	queries: Required<CacheQueries> = { members: true, memberSearch: true, bans: true, guilds: true };
	/** Whether member joins and leaves update the cached guild member count. */
	trackMemberCount = false;
	__logger__?: Logger;
	private pluginResourceNames = new Set<string>();
	private pluginResourcePacketHandlers: {
		handler: (event: GatewayDispatchPayload, cache: Cache) => Awaitable<void>;
		plugin: string;
	}[] = [];
	private pluginResourcePacketErrorLogger?: (plugin: string, error: unknown) => void;
	private guildWrites = new GuildWriteQueue();
	private structureOptions?: CacheStructuresOptions;

	constructor(
		public intents: number,
		public adapter: Adapter,
		disabledCache: DisabledCache,
		client: UsingClient,
	) {
		this.buildCache(disabledCache, client);
	}

	buildCache(disabledCache: DisabledCache, client: UsingClient) {
		for (const name of this.pluginResourceNames) {
			delete (this as Record<string, unknown>)[name];
		}
		this.pluginResourceNames.clear();
		this.pluginResourcePacketHandlers = [];
		// Rebuilt resources start new structure caches; the old ones must stop being invalidated by the adapter.
		this.guilds?.structures?.dispose();
		this.channels?.structures?.dispose();
		this.roles?.structures?.dispose();
		this.overwrites?.structures?.dispose();
		this.pluginResourcePacketErrorLogger = (client as { logger?: Pick<Logger, 'error'> }).logger
			? (plugin, error) =>
					(client as { logger: Pick<Logger, 'error'> }).logger.error(
						`[plugin:${plugin}] cache.resource.onPacket failed`,
						error,
					)
			: undefined;

		// non-guild based
		this.users = disabledCache.users ? undefined : new Users(this, client);
		this.guilds = disabledCache.guilds ? undefined : new Guilds(this, client);

		// guild based
		this.members = disabledCache.members ? undefined : new Members(this, client);
		this.voiceStates = disabledCache.voiceStates ? undefined : new VoiceStates(this, client);
		this.presences = disabledCache.presences ? undefined : new Presences(this, client);
		this.bans = disabledCache.bans ? undefined : new Bans(this, client);

		// guild related
		this.roles = disabledCache.roles ? undefined : new Roles(this, client);
		this.overwrites = disabledCache.overwrites ? undefined : new Overwrites(this, client);
		this.channels = disabledCache.channels ? undefined : new Channels(this, client);
		this.emojis = disabledCache.emojis ? undefined : new Emojis(this, client);
		this.stickers = disabledCache.stickers ? undefined : new Stickers(this, client);
		this.stageInstances = disabledCache.stageInstances ? undefined : new StageInstances(this, client);
		this.messages = disabledCache.messages ? undefined : new Messages(this, client);

		this.onPacket = disabledCache.onPacket
			? ((() => {
					//
				}) as any as () => Promise<void>)
			: this.onPacketWithPluginResources.bind(this);

		const pluginResources = [
			...((client as { pluginRegistry?: { cacheResources?: PluginCacheResourceContributionLike[] } }).pluginRegistry
				?.cacheResources ?? []),
		].sort((left, right) => left.sequence - right.sequence);
		for (const contribution of pluginResources) {
			(this as Record<string, unknown>)[contribution.name] = new contribution.resource(this, client);
			this.pluginResourceNames.add(contribution.name);
			if (contribution.onPacket) {
				this.pluginResourcePacketHandlers.push({
					handler: contribution.onPacket,
					plugin: contribution.record?.identity ?? contribution.name,
				});
			}
		}
		this.applyStructureOptions();
	}

	/** @internal Sets which resources reuse built structures; resources rebuilt later keep the setting. */
	configureStructures(options: CacheStructuresOptions | undefined) {
		this.structureOptions = options;
		this.applyStructureOptions();
	}

	private applyStructureOptions() {
		const options = this.structureOptions;
		if (this.guilds) this.guilds.structures = replaceStructureCache(this.guilds.structures, options, 'guilds');
		if (this.channels) this.channels.structures = replaceStructureCache(this.channels.structures, options, 'channels');
		if (this.roles) this.roles.structures = replaceStructureCache(this.roles.structures, options, 'roles');
		if (this.overwrites) {
			this.overwrites.structures = replaceStructureCache(this.overwrites.structures, options, 'overwrites');
		}
	}

	flush(): ReturnCache<void> {
		return this.adapter.flush() as void;
	}

	// internal use ./structures
	hasIntent(intent: keyof typeof GatewayIntentBits) {
		return (this.intents & GatewayIntentBits[intent]) === GatewayIntentBits[intent];
	}

	get hasGuildsIntent() {
		return this.hasIntent('Guilds');
	}

	get hasRolesIntent() {
		return this.hasGuildsIntent;
	}

	get hasChannelsIntent() {
		return this.hasGuildsIntent;
	}

	get hasGuildMembersIntent() {
		return this.hasIntent('GuildMembers');
	}

	get hasGuildExpressionsIntent() {
		return this.hasIntent('GuildExpressions');
	}

	get hasVoiceStatesIntent() {
		return this.hasIntent('GuildVoiceStates');
	}

	get hasPresenceUpdates() {
		return this.hasIntent('GuildPresences');
	}

	get hasDirectMessages() {
		return this.hasIntent('DirectMessages');
	}

	get hasModerationIntent() {
		return this.hasIntent('GuildModeration');
	}

	async bulkGet<const Keys extends readonly BulkGetKey[]>(keys: Keys): Promise<BulkGetResult<Keys[number][0]>> {
		const allData: Partial<Record<BulkGetKey[0], string[][]>> = {};
		for (const [type, id, guildId] of keys) {
			switch (type) {
				case 'messages':
				case 'bans':
				case 'voiceStates':
				case 'members':
				case 'presences':
					{
						if (!allData[type]) {
							allData[type] = [];
						}
						allData[type]!.push([id, guildId!]);
					}
					break;
				case 'roles':
				case 'stickers':
				case 'channels':
				case 'stageInstances':
				case 'emojis':
				case 'users':
				case 'guilds':
				case 'overwrites':
					{
						if (!allData[type]) {
							allData[type] = [];
						}
						allData[type]!.push([id]);
					}
					break;
				default:
					throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid type ${type}` } });
			}
		}

		const obj: BulkGetResult = {};

		for (const i in allData) {
			const key = i as BulkGetKey[0];
			const values = allData[key]!;
			obj[key] = [];
			for (const value of values) {
				const g = await this[key]?.get(value[0], value[1]);
				if (!g) {
					continue;
				}
				obj[key]!.push(g as never);
			}
		}

		return obj as BulkGetResult<Keys[number][0]>;
	}

	/** @internal Returns the built-in MemoryAdapter when bulk writes are neither overridden nor spied on. */
	getDirectMemoryAdapter(patch: boolean): MemoryAdapter<any> | undefined {
		const adapter = this.adapter;
		if (!(adapter instanceof MemoryAdapter)) return undefined;
		// Direct writes construct keys inline. A custom ban or user key must go through the resource's hash method.
		if (
			this.bans &&
			(this.bans.hashGuildId !== Bans.prototype.hashGuildId || this.bans.hashId !== Bans.prototype.hashId)
		)
			return undefined;
		if (this.users && this.users.hashId !== Users.prototype.hashId) return undefined;
		if (patch) {
			if (this.bulkPatch !== defaultCacheBulkPatch) return undefined;
			if (adapter.bulkPatch !== defaultMemoryBulkPatch) return undefined;
		} else {
			if (this.bulkSet !== defaultCacheBulkSet) return undefined;
			if (adapter.bulkSet !== defaultMemoryBulkSet) return undefined;
		}
		return adapter;
	}

	private _buildBulkWrites(keys: BulkWriteKey[]) {
		const writes: AdapterEntry[] = [];
		const removals = new Set<string>();
		let cachedGuildId: string | undefined;
		let cachedRelationships: Partial<Record<GuildBased | GuildRelated, string>> | undefined;
		for (const [from, type, data, id, guildId] of keys) {
			switch (type) {
				case 'roles':
				case 'stickers':
				case 'channels':
				case 'stageInstances':
				case 'emojis':
				case 'overwrites':
				case 'messages': {
					const resource = this[type];
					if (!resource?.filter(data, id, guildId, from)) continue;
					if (type === 'overwrites') {
						const hashed = resource.hashId(id);
						if (!data?.length) {
							for (let i = writes.length - 1; i >= 0; i--) {
								if (writes[i]![0] === hashed) writes.splice(i, 1);
							}
							removals.add(hashed);
							continue;
						}
						removals.delete(hashed);
					}
					if (guildId !== cachedGuildId) {
						cachedGuildId = guildId;
						cachedRelationships = {};
					}
					const relationship = (cachedRelationships![type] ??= resource.hashId(guildId!));
					if (type !== 'overwrites' && type !== 'messages' && type !== 'channels') data.guild_id = guildId;
					if (type === 'messages' && data?.author?.id && this.users?.filter(data.author, data.author.id, from)) {
						writes.push([this.users.hashId(data.author.id), data.author, [this.users.namespace, data.author.id]]);
					}
					writes.push([resource.hashId(id), resource.parse(data, id, guildId!), [relationship, id]]);
					break;
				}
				case 'bans':
				case 'voiceStates':
				case 'members':
				case 'presences': {
					const resource = this[type];
					if (!resource?.filter(data, id, guildId, from)) continue;
					if (guildId !== cachedGuildId) {
						cachedGuildId = guildId;
						cachedRelationships = {};
					}
					const relationship = (cachedRelationships![type] ??= resource.hashId(guildId!));
					data.guild_id = guildId;
					writes.push([resource.hashGuildId(guildId!, id), resource.parse(data, id, guildId!), [relationship, id]]);
					break;
				}
				case 'users':
				case 'guilds': {
					const resource = this[type];
					if (!resource?.filter(data, id, from)) continue;
					writes.push([resource.hashId(id), data, [resource.namespace, id]]);
					break;
				}
				default:
					throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid type ${type}` } });
			}
		}
		this.messages?.preserveAuthors(writes);
		return { writes, removals: removals.size ? [...removals] : [] };
	}

	private _writeBulkDirect(adapter: MemoryAdapter<any>, keys: BulkWriteKey[], patch: boolean) {
		for (const [from, type, data, id, guildId] of keys) {
			switch (type) {
				case 'roles':
				case 'stickers':
				case 'channels':
				case 'stageInstances':
				case 'emojis':
				case 'overwrites':
				case 'messages': {
					const resource = this[type];
					if (!resource?.filter(data, id, guildId, from)) continue;
					const ns = resource.namespace;
					if (type === 'overwrites' && !data?.length) {
						const bucketKey = bucketKeyOf(ns, id);
						if (adapter.buckets.get(ns)?.has(bucketKey)) adapter.remove(`${ns}.${bucketKey}`);
						continue;
					}
					if (type !== 'overwrites' && type !== 'messages' && type !== 'channels') data.guild_id = guildId;
					if (type === 'messages' && data?.author?.id && this.users?.filter(data.author, data.author.id, from)) {
						const userNs = this.users.namespace;
						const authorId = data.author.id;
						adapter.writeEntry(userNs, bucketKeyOf(userNs, authorId), data.author, '', authorId, patch);
					}
					adapter.writeEntry(
						ns,
						bucketKeyOf(ns, id),
						resource.parse(data, id, guildId!),
						bucketKeyOf(ns, guildId!),
						id,
						patch,
					);
					break;
				}
				case 'bans':
				case 'voiceStates':
				case 'members':
				case 'presences': {
					const resource = this[type];
					if (!resource?.filter(data, id, guildId, from)) continue;
					const ns = resource.namespace;
					const scope = bucketKeyOf(ns, guildId!);
					const bucketKey =
						id.startsWith(ns) && id.charCodeAt(ns.length) === 46 ? id.slice(ns.length + 1) : `${scope}.${id}`;
					data.guild_id = guildId;
					adapter.writeEntry(ns, bucketKey, resource.parse(data, id, guildId!), scope, id, patch);
					break;
				}
				case 'users':
				case 'guilds': {
					const resource = this[type];
					if (!resource?.filter(data, id, from)) continue;
					const ns = resource.namespace;
					adapter.writeEntry(ns, bucketKeyOf(ns, id), data, '', id, patch);
					break;
				}
				default:
					throw new SeyfertError('INTERNAL_ERROR', { metadata: { detail: `Invalid type ${type}` } });
			}
		}
	}

	async bulkPatch(keys: BulkWriteKey[]) {
		const direct = this.getDirectMemoryAdapter(true);
		if (direct) {
			this._writeBulkDirect(direct, keys, true);
			return;
		}
		const { writes, removals } = this._buildBulkWrites(keys);
		if (writes.length) await this.adapter.bulkPatch(writes);
		if (removals.length) await this.adapter.bulkRemove(removals);
	}

	async bulkSet(keys: BulkWriteKey[]) {
		const direct = this.getDirectMemoryAdapter(false);
		if (direct) {
			this._writeBulkDirect(direct, keys, false);
			return;
		}
		const { writes, removals } = this._buildBulkWrites(keys);
		if (writes.length) await this.adapter.bulkSet(writes);
		if (removals.length) await this.adapter.bulkRemove(removals);
	}

	onPacket(event: GatewayDispatchPayload): Promise<void> {
		return this.onPacketWithPluginResources(event);
	}

	private async onPacketWithPluginResources(event: GatewayDispatchPayload) {
		if (this.trackMemberCount)
			await this.withGuildWriteOrder(event, 'cache', () => this.guildWrites.write(() => this.onPacketDefault(event)));
		else await this.onPacketDefault(event);
		for (const contribution of this.pluginResourcePacketHandlers) {
			try {
				await contribution.handler(event, this);
			} catch (error) {
				this.pluginResourcePacketErrorLogger?.(contribution.plugin, error);
			}
		}
	}

	private appendUserAndMember(
		data: BulkWriteKey[],
		user: APIUser | undefined,
		member?: Partial<APIInteractionGuildMember>,
		guildId?: string,
	) {
		if (!user?.id) return;
		if (this.users) data.push([CacheFrom.Gateway, 'users', user, user.id]);
		if (this.members && member && guildId) {
			// Interaction permissions include channel overwrites and must stay local to the interaction.
			const { permissions: _permissions, ...guildMember } = member;
			guildMember.user = user;
			data.push([CacheFrom.Gateway, 'members', guildMember, user.id, guildId]);
		}
	}

	/** @internal Keeps cache ordering across asynchronous gateway and event stages. */
	withGuildWriteOrder<T>(
		event: GatewayDispatchPayload,
		stage: GuildWriteStage,
		handle: () => Awaitable<T>,
	): Promise<T> {
		try {
			return this.trackMemberCount ? this.guildWrites.run(event, stage, handle) : Promise.resolve(handle());
		} catch (error) {
			return Promise.reject(error);
		}
	}

	/** @internal Isolates concurrent callbacks from the dispatch's cache phase. */
	withoutGuildWriteOrder<T>(handle: () => T): T {
		return this.guildWrites.outside(handle);
	}

	// Discord only sends member_count in GUILD_CREATE, so joins and leaves have to keep it current.
	private adjustMemberCount(guildId: string, delta: number) {
		return this.guilds?.incrementMemberCount(CacheFrom.Gateway, guildId, delta);
	}

	private appendMessageUsers(
		data: BulkWriteKey[],
		message: Partial<GatewayMessageCreateDispatchData>,
		guildId?: string,
	) {
		for (const mention of message.mentions ?? []) {
			const { member, ...user } = mention;
			this.appendUserAndMember(data, user, member, guildId);
		}
		this.appendUserAndMember(data, message.author, message.member, guildId);
	}

	protected async onPacketDefault(event: GatewayDispatchPayload) {
		switch (event.t) {
			case 'READY':
				this.messages?.preserveAuthors(event.d.user.id);
				await this.users?.set(CacheFrom.Gateway, event.d.user.id, event.d.user);
				break;
			case 'GUILD_CREATE':
			case 'GUILD_UPDATE':
			case 'RAW_GUILD_CREATE':
				if (this.guilds) {
					await this.guilds.patch(
						CacheFrom.Gateway,
						event.d.id,
						Object.hasOwn(event.d, 'unavailable') ? event.d : { unavailable: false, ...event.d },
					);
				}
				break;
			case 'GUILD_DELETE':
			case 'RAW_GUILD_DELETE':
				if (event.d.unavailable) await this.guilds?.patch(CacheFrom.Gateway, event.d.id, event.d);
				else await this.guilds?.remove(event.d.id);
				break;
			case 'CHANNEL_CREATE':
			case 'CHANNEL_UPDATE':
				{
					if ('guild_id' in event.d) {
						const channel = event.d;
						// Both writes are issued in this tick, so neither can land after a later packet's write.
						await settleMemberWrites([
							(async () => this.channels?.set(CacheFrom.Gateway, channel.id, channel.guild_id!, channel))(),
							(async () => {
								// An empty list clears overwrites removed since the last snapshot.
								if (channel.permission_overwrites)
									await this.overwrites?.set(
										CacheFrom.Gateway,
										channel.id,
										channel.guild_id!,
										channel.permission_overwrites,
									);
							})(),
						]);
					} else if (event.d.type === ChannelType.DM) {
						await this.channels?.set(CacheFrom.Gateway, event.d.recipients![0]?.id, '@me', event.d);
					}
				}
				break;
			case 'CHANNEL_DELETE':
				await this.channels?.remove(event.d.id, 'guild_id' in event.d ? event.d.guild_id! : '@me');
				break;
			case 'GUILD_ROLE_CREATE':
			case 'GUILD_ROLE_UPDATE':
				await this.roles?.set(CacheFrom.Gateway, event.d.role.id, event.d.guild_id, event.d.role);
				break;
			case 'GUILD_ROLE_DELETE':
				await this.roles?.remove(event.d.role_id, event.d.guild_id);
				break;
			case 'GUILD_BAN_ADD':
				await this.bans?.set(CacheFrom.Gateway, event.d.user.id, event.d.guild_id, event.d);
				break;
			case 'GUILD_BAN_REMOVE':
				await this.bans?.remove(event.d.user.id, event.d.guild_id);
				break;
			case 'GUILD_EMOJIS_UPDATE':
				{
					await this.emojis?.remove(await this.emojis?.keys(event.d.guild_id), event.d.guild_id);
					await this.emojis?.set(
						CacheFrom.Gateway,
						event.d.emojis.map(x => [x.id!, x] as [string, APIEmoji]),
						event.d.guild_id,
					);
				}
				break;
			case 'GUILD_STICKERS_UPDATE':
				{
					await this.stickers?.remove(await this.stickers?.keys(event.d.guild_id), event.d.guild_id);
					await this.stickers?.set(
						CacheFrom.Gateway,
						event.d.stickers.map(x => [x.id, x] as [string, APISticker]),
						event.d.guild_id,
					);
				}
				break;
			case 'GUILD_MEMBERS_CHUNK': {
				const data: Parameters<Cache['bulkSet']>[0] = [];

				if (this.members) {
					for (const member of event.d.members) {
						data.push(
							[CacheFrom.Gateway, 'members', member, member.user.id, event.d.guild_id],
							[CacheFrom.Gateway, 'users', member.user, member.user.id],
						);
					}
				}

				if (this.presences && event.d.presences) {
					for (const presence of event.d.presences) {
						data.push([CacheFrom.Gateway, 'presences', presence, presence.user.id, event.d.guild_id]);
					}
				}

				if (data.length) {
					await this.bulkSet(data);
				}
				break;
			}
			case 'GUILD_MEMBER_ADD':
				if (!this.trackMemberCount) {
					if (event.d.user) await this.members?.set(CacheFrom.Gateway, event.d.user.id, event.d.guild_id, event.d);
					break;
				}
				await settleMemberWrites([
					this.adjustMemberCount(event.d.guild_id, 1),
					(async () => {
						if (event.d.user) await this.members?.set(CacheFrom.Gateway, event.d.user.id, event.d.guild_id, event.d);
					})(),
				]);
				break;
			case 'GUILD_MEMBER_UPDATE':
				if (event.d.user) await this.members?.set(CacheFrom.Gateway, event.d.user.id, event.d.guild_id, event.d);
				break;
			case 'GUILD_MEMBER_REMOVE':
				await settleMemberWrites([
					this.trackMemberCount ? this.adjustMemberCount(event.d.guild_id, -1) : undefined,
					(async () => this.members?.remove(event.d.user.id, event.d.guild_id))(),
					(async () => this.presences?.remove(event.d.user.id, event.d.guild_id))(),
				]);
				break;
			case 'INTERACTION_CREATE':
				{
					const data: BulkWriteKey[] = [];
					const resolved = event.d.data && 'resolved' in event.d.data ? event.d.data.resolved : undefined;
					if (resolved && 'messages' in resolved) {
						for (const message of Object.values(resolved.messages)) {
							this.appendMessageUsers(data, message, event.d.guild_id);
						}
					}
					if (resolved && 'users' in resolved) {
						for (const [id, user] of Object.entries(resolved.users ?? {})) {
							this.appendUserAndMember(data, user, resolved.members?.[id], event.d.guild_id);
						}
					}
					this.appendUserAndMember(data, event.d.member?.user ?? event.d.user, event.d.member, event.d.guild_id);

					if (data.length) await this.bulkPatch(data);
				}
				break;
			case 'MESSAGE_REACTION_ADD':
			case 'TYPING_START':
				{
					const data: BulkWriteKey[] = [];
					this.appendUserAndMember(data, event.d.member?.user, event.d.member, event.d.guild_id);
					if (data.length) await this.bulkPatch(data);
				}
				break;

			case 'PRESENCE_UPDATE':
				// Should update member data?
				await this.presences?.set(CacheFrom.Gateway, event.d.user.id, event.d.guild_id, event.d);
				break;

			case 'THREAD_CREATE':
			case 'THREAD_UPDATE':
				{
					// Both writes are issued in this tick, so neither can land after a later packet's write.
					await settleMemberWrites([
						(async () => {
							if (event.d.guild_id) await this.channels?.set(CacheFrom.Gateway, event.d.id, event.d.guild_id, event.d);
						})(),
						(async () => {
							if (event.d.permission_overwrites)
								await this.overwrites?.set(
									CacheFrom.Gateway,
									event.d.id,
									event.d.guild_id!,
									event.d.permission_overwrites,
								);
						})(),
					]);
				}
				break;

			case 'THREAD_DELETE':
				await this.channels?.remove(event.d.id, event.d.guild_id);
				break;

			// Upsert only: a cached thread missing from the sync may be archived or hidden; only THREAD_DELETE proves it gone.
			case 'THREAD_LIST_SYNC':
				if (this.channels && event.d.threads.length) {
					// The current user's thread members arrive beside the threads; GUILD_CREATE carries them inline.
					const members = new Map<string, APIThreadMember>();
					for (const member of event.d.members) if (member.id) members.set(member.id, member);
					await this.channels.set(
						CacheFrom.Gateway,
						event.d.threads.map(thread => {
							const member = members.get(thread.id);
							return [thread.id, member ? { ...thread, member } : thread] as [string, APIThreadChannel];
						}),
						event.d.guild_id,
					);
				}
				break;

			// Only carried members are written: member_count is approximate, and a partial thread is never cached.
			case 'THREAD_MEMBERS_UPDATE':
				{
					const data: BulkWriteKey[] = [];
					for (const added of event.d.added_members ?? []) {
						if (added.member) this.appendUserAndMember(data, added.member.user, added.member, event.d.guild_id);
					}
					if (data.length) await this.bulkPatch(data);
				}
				break;

			case 'USER_UPDATE':
				this.messages?.preserveAuthors(event.d.id);
				await this.users?.set(CacheFrom.Gateway, event.d.id, event.d);
				break;

			case 'VOICE_STATE_UPDATE':
				{
					const data: BulkWriteKey[] = [];
					this.appendUserAndMember(data, event.d.member?.user, event.d.member, event.d.guild_id);
					// Issue the voice state write in this tick too, so it cannot land after a later packet's write.
					await settleMemberWrites([
						data.length ? this.bulkPatch(data) : undefined,
						(async () => {
							if (!event.d.guild_id) return;
							if (event.d.channel_id != null) {
								await this.voiceStates?.set(CacheFrom.Gateway, event.d.user_id, event.d.guild_id, event.d);
							} else {
								await this.voiceStates?.remove(event.d.user_id, event.d.guild_id);
							}
						})(),
					]);
				}
				break;
			case 'VOICE_CHANNEL_STATUS_UPDATE':
				await this.channels?.patch(CacheFrom.Gateway, event.d.id, event.d.guild_id, {
					status: event.d.status ?? null,
				});
				break;
			case 'STAGE_INSTANCE_CREATE':
			case 'STAGE_INSTANCE_UPDATE':
				await this.stageInstances?.set(CacheFrom.Gateway, event.d.channel_id, event.d.guild_id, event.d);
				break;
			case 'STAGE_INSTANCE_DELETE':
				await this.stageInstances?.remove(event.d.channel_id, event.d.guild_id);
				break;
			case 'MESSAGE_CREATE':
			case 'MESSAGE_UPDATE':
				{
					const data: BulkWriteKey[] = [];
					if (this.messages) {
						data.push([CacheFrom.Gateway, 'messages', event.d, event.d.id, event.d.channel_id]);
					}

					this.appendMessageUsers(data, event.d, event.d.guild_id);

					if (data.length) await this.bulkPatch(data);
				}
				break;
			case 'MESSAGE_DELETE':
				await this.messages?.remove(event.d.id, event.d.channel_id);
				break;
			case 'MESSAGE_DELETE_BULK':
				await this.messages?.remove(event.d.ids, event.d.channel_id);
				break;
		}
	}

	/**
	 * Destructively validates the adapter by flushing its complete storage before, during, and after the run.
	 *
	 * This partial conformance check covers only users, members, channels, and permission overwrites.
	 */
	testAdapter() {
		return testCacheAdapter(this, CacheFrom.Test);
	}
}

const defaultMemoryBulkSet = MemoryAdapter.prototype.bulkSet;
const defaultMemoryBulkPatch = MemoryAdapter.prototype.bulkPatch;
const defaultCacheBulkSet = Cache.prototype.bulkSet;
const defaultCacheBulkPatch = Cache.prototype.bulkPatch;

export enum CacheFrom {
	Gateway = 1,
	Rest,
	Test,
}

function replaceStructureCache<V>(
	current: StructureCache<V> | undefined,
	options: CacheStructuresOptions | undefined,
	resource: CacheStructureResource,
) {
	current?.dispose();
	return structuresEnabled(options, resource) ? new StructureCache<V>() : undefined;
}

// An ordered cache phase must drain both writes before a later snapshot can start, including on failure.
async function settleMemberWrites(writes: Awaitable<unknown>[]) {
	const outcomes = await Promise.allSettled(writes);
	for (const outcome of outcomes) {
		if (outcome.status === 'rejected') throw outcome.reason;
	}
}
