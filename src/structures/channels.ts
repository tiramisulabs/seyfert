import { Attachment, AttachmentBuilder, PollBuilder, resolveAttachment } from '../builders';
import type { ReturnCache } from '../cache';
import type { Overwrites } from '../cache/resources/overwrites';
import {
	type BaseChannelStructure,
	type BaseGuildChannelStructure,
	type CategoryChannelStructure,
	type DirectoryChannelStructure,
	type DMChannelStructure,
	type ForumChannelStructure,
	type GroupDMChannelStructure,
	type GuildMemberStructure,
	type GuildStructure,
	type MediaChannelStructure,
	type MessageStructure,
	type NewsChannelStructure,
	type StageChannelStructure,
	type TextGuildChannelStructure,
	type ThreadChannelStructure,
	Transformers,
	type UserStructure,
	type VoiceChannelStructure,
	type VoiceStateStructure,
	type WebhookStructure,
} from '../client/transformers';
import type { SeyfertChannelMap, UsingClient } from '../commands';
import { Formatter } from '../common/it/formatter';
import { fakePromise } from '../common/it/utils';
import type { ChannelShorterOverwriteBody } from '../common/shorters/channels';
import type { CreateInviteFromChannel } from '../common/shorters/invites';
import type { MethodContext } from '../common/types/options';
import type { EmojiResolvable } from '../common/types/resolvables';
import type { ObjectToLower, StringToNumber, ToClass } from '../common/types/util';
import type {
	MessageCreateBodyRequest,
	MessageUpdateBodyRequest,
	ResolverProps,
	ThreadOnlyCreateBodyRequest,
} from '../common/types/write';
import { mix } from '../deps/mixer';
import {
	type APIChannelBase,
	type APIDMChannel,
	type APIGuildCategoryChannel,
	type APIGuildChannel,
	type APIGuildForumChannel,
	type APIGuildForumDefaultReactionEmoji,
	type APIGuildForumTag,
	type APIGuildMediaChannel,
	type APIGuildStageVoiceChannel,
	type APIGuildVoiceChannel,
	type APIInteractionDataResolvedChannel,
	type APINewsChannel,
	type APITextChannel,
	type APIThreadChannel,
	ChannelFlags,
	ChannelType,
	type RESTGetAPIChannelMessageReactionUsersQuery,
	type RESTGetAPIChannelMessagesPinsQuery,
	type RESTGetAPIChannelMessagesQuery,
	type RESTPatchAPIChannelJSONBody,
	type RESTPatchAPIGuildChannelPositionsJSONBody,
	type RESTPostAPIChannelWebhookJSONBody,
	type RESTPostAPIGuildChannelJSONBody,
	type SortOrderType,
	type ThreadAutoArchiveDuration,
	VideoQualityMode,
} from '../types';
import { DiscordBase } from './extra/DiscordBase';
import { defineLazyProperties } from './extra/lazy';
import { PermissionsBitField } from './extra/Permissions';
import type { GuildMember } from './GuildMember';
import type { GuildRole } from './GuildRole';
import { StageInstance } from './StageInstance';

export class BaseNoEditableChannel<T extends ChannelType> extends DiscordBase<APIChannelBase<ChannelType>> {
	declare type: T;

	static __intent__(id: '@me'): 'DirectMessages';
	static __intent__(id: string): 'DirectMessages' | 'Guilds';
	static __intent__(id: string) {
		return id === '@me' ? 'DirectMessages' : 'Guilds';
	}

	/** The URL to the channel */
	get url() {
		return Formatter.channelLink(this.id);
	}

	fetch(mode?: 'rest' | 'flow'): Promise<AllChannels>;
	fetch(mode: 'cache'): ReturnCache<AllChannels | undefined>;
	fetch(mode: 'cache' | 'rest' | 'flow' = 'flow') {
		switch (mode) {
			case 'cache':
				return (
					this.client.cache.channels?.get(this.id) ||
					(this.client.cache.adapter.isAsync ? (Promise.resolve() as any) : undefined)
				);
			default:
				return this.client.channels.fetch(this.id, mode === 'rest');
		}
	}

	delete(reason?: string): Promise<this> {
		return this.client.channels.delete(this.id, { reason }) as unknown as Promise<this>;
	}

	toString() {
		return Formatter.channelMention(this.id);
	}

	isStage(): this is StageChannel {
		return this.type === ChannelType.GuildStageVoice;
	}

	isMedia(): this is MediaChannel {
		return this.type === ChannelType.GuildMedia;
	}

	isDM(): this is DMChannel {
		return [ChannelType.DM, ChannelType.GroupDM].includes(this.type);
	}

	isForum(): this is ForumChannel {
		return this.type === ChannelType.GuildForum;
	}

	isThread(): this is ThreadChannel {
		return [ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread].includes(this.type);
	}

	isDirectory(): this is DirectoryChannel {
		return this.type === ChannelType.GuildDirectory;
	}

	isVoice(): this is VoiceChannel {
		return this.type === ChannelType.GuildVoice;
	}

	isTextGuild(): this is TextGuildChannel {
		return this.type === ChannelType.GuildText;
	}

	isCategory(): this is CategoryChannel {
		return this.type === ChannelType.GuildCategory;
	}

	isNews(): this is NewsChannel {
		return this.type === ChannelType.GuildAnnouncement;
	}

	isTextable(): this is AllTextableChannels {
		return 'messages' in this;
	}

	isGuildTextable(): this is AllGuildTextableChannels {
		return !this.isDM() && this.isTextable();
	}

	isNamed(): this is AllNamedChannels {
		return typeof (this as { name?: unknown }).name === 'string';
	}

	isGuild(): this is AllGuildChannels | BaseGuildChannelStructure {
		return !this.isDM();
	}

	isThreadOnly(): this is ForumChannel | MediaChannel {
		return this.isForum() || this.isMedia();
	}

	is<T extends (keyof IChannelTypes)[]>(channelTypes: T): this is IChannelTypes[T[number]] {
		return channelTypes.some(x => ChannelType[x] === this.type);
	}

	static allMethods(ctx: MethodContext<{ guildId: string }>) {
		return {
			list: (force = false): Promise<AllChannels[]> => ctx.client.guilds.channels.list(ctx.guildId, force),
			fetch: (id: string, force = false): Promise<AllChannels> =>
				ctx.client.guilds.channels.fetch(ctx.guildId, id, force),
			create: <T extends GuildChannelTypes = GuildChannelTypes>(
				body: RESTPostAPIGuildChannelJSONBody & { type: T },
				reason?: string,
			): Promise<SeyfertChannelMap[T]> =>
				ctx.client.guilds.channels.create(ctx.guildId, body as never, reason) as Promise<SeyfertChannelMap[T]>,
			delete: (id: string, reason?: string): Promise<AllChannels> =>
				ctx.client.guilds.channels.delete(ctx.guildId, id, reason),
			edit: (id: string, body: RESTPatchAPIChannelJSONBody, reason?: string): Promise<AllChannels> =>
				ctx.client.guilds.channels.edit(ctx.guildId, id, body, reason),
			editPositions: (body: RESTPatchAPIGuildChannelPositionsJSONBody, reason?: string) =>
				ctx.client.guilds.channels.editPositions(ctx.guildId, body, reason),
		};
	}
}

export class BaseChannel<T extends ChannelType> extends BaseNoEditableChannel<T> {
	edit(body: RESTPatchAPIChannelJSONBody, reason?: string): Promise<this> {
		return this.client.channels.edit(this.id, body, {
			reason,
			guildId: 'guildId' in this ? (this.guildId as string) : '@me',
		}) as Promise<this>;
	}
}

interface IChannelTypes {
	GuildStageVoice: StageChannel;
	GuildMedia: MediaChannel;
	DM: DMChannel;
	GuildForum: ForumChannel;
	AnnouncementThread: ThreadChannel;
	PrivateThread: ThreadChannel;
	PublicThread: ThreadChannel;
	GuildDirectory: DirectoryChannel;
	GuildVoice: VoiceChannel;
	GuildText: TextGuildChannel;
	GuildCategory: CategoryChannel;
	GuildAnnouncement: NewsChannel;
}

export interface BaseGuildChannel extends ObjectToLower<Omit<APIGuildChannel<ChannelType>, 'permission_overwrites'>> {}
export class BaseGuildChannel extends BaseChannel<ChannelType> {
	declare guildId: string;
	declare invites: ReturnType<typeof channelInvites>;
	/** Methods for this channel's overwrites; the payload's `permission_overwrites` live in `cache.overwrites`. */
	declare permissionOverwrites: ReturnType<typeof channelPermissionOverwrites>;

	constructor(client: UsingClient, data: APIGuildChannel<ChannelType>) {
		super(client, data);
	}

	memberPermissions(member: GuildMember, checkAdmin = true) {
		return this.client.channels.memberPermissions(this.id, member, checkAdmin);
	}

	rolePermissions(role: GuildRole, checkAdmin = true) {
		return this.client.channels.rolePermissions(this.id, role, checkAdmin);
	}

	overwritesFor(member: GuildMember) {
		return this.client.channels.overwritesFor(this.id, member);
	}

	guild(mode?: 'rest' | 'flow'): Promise<GuildStructure<'cached' | 'api'>>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;
	guild(mode: 'cache' | 'rest' | 'flow' = 'flow') {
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

	get url() {
		return Formatter.channelLink(this.id, this.guildId);
	}

	/**
	 * Whether Discord obfuscated this channel because the bot cannot view it.
	 * An obfuscated channel is named `___hidden___` and gets its full data in a channel update
	 * once the bot is given `ViewChannel`.
	 */
	get obfuscated() {
		return ((this.flags ?? 0) & ChannelFlags.ChannelObfuscated) !== 0;
	}

	setPosition(position: number, reason?: string) {
		return this.edit({ position }, reason);
	}

	setName(name: string, reason?: string) {
		return this.edit({ name }, reason);
	}

	setParent(parent_id: string | null, reason?: string) {
		return this.edit({ parent_id }, reason);
	}

	setRatelimitPerUser(rate_limit_per_user: number | null | undefined) {
		return this.edit({ rate_limit_per_user });
	}

	setNsfw(nsfw = true, reason?: string) {
		return this.edit({ nsfw }, reason);
	}
}

function channelInvites(channel: BaseGuildChannel) {
	return {
		list: () => channel.client.invites.channels.list(channel.id),
		create: (data: Omit<CreateInviteFromChannel, 'channelId'>) =>
			channel.client.invites.channels.create({
				...data,
				channelId: channel.id,
			}),
		delete: (code: string, reason?: string) => channel.client.invites.delete(code, reason),
	};
}

function channelPermissionOverwrites(channel: BaseGuildChannel) {
	return {
		fetch: (): ReturnType<Overwrites['get']> =>
			channel.client.cache.overwrites?.get(channel.id) ||
			(channel.client.cache.adapter.isAsync ? (Promise.resolve() as never) : undefined),
		values: (): ReturnCache<ReturnType<Overwrites['values']>> =>
			channel.guildId
				? channel.client.cache.overwrites?.values(channel.guildId) ||
					(channel.client.cache.adapter.isAsync ? (Promise.resolve([]) as never) : [])
				: channel.client.cache.adapter.isAsync
					? (Promise.resolve([]) as never)
					: [],
		edit: (overwriteId: string, body: ChannelShorterOverwriteBody, reason?: string) =>
			channel.client.channels.editOverwrite(channel.id, overwriteId, body, { guildId: channel.guildId, reason }),
		delete: (overwriteId: string, reason?: string) =>
			channel.client.channels.deleteOverwrite(channel.id, overwriteId, { guildId: channel.guildId, reason }),
	};
}

defineLazyProperties(BaseGuildChannel, {
	invites: channelInvites,
	permissionOverwrites: channelPermissionOverwrites,
});

export interface MessagesMethods extends BaseNoEditableChannel<ChannelType> {}
export class MessagesMethods extends DiscordBase {
	typing() {
		return this.client.channels.typing(this.id);
	}

	declare messages: ReturnType<typeof MessagesMethods.messages>;
	declare pins: ReturnType<typeof MessagesMethods.pins>;
	declare reactions: ReturnType<typeof MessagesMethods.reactions>;

	static messages(ctx: MethodContext<{ channelId: string }>) {
		return {
			write: (body: MessageCreateBodyRequest): Promise<MessageStructure> =>
				ctx.client.messages.write(ctx.channelId, body),
			edit: (messageId: string, body: MessageUpdateBodyRequest): Promise<MessageStructure> =>
				ctx.client.messages.edit(messageId, ctx.channelId, body),
			crosspost: (messageId: string, reason?: string): Promise<MessageStructure> =>
				ctx.client.messages.crosspost(messageId, ctx.channelId, reason),
			delete: (messageId: string, reason?: string) => ctx.client.messages.delete(messageId, ctx.channelId, reason),
			fetch: (messageId: string, force = false): Promise<MessageStructure> =>
				ctx.client.messages.fetch(messageId, ctx.channelId, force),
			purge: (messages: string[], reason?: string) => ctx.client.messages.purge(messages, ctx.channelId, reason),
			list: (fetchOptions?: RESTGetAPIChannelMessagesQuery): Promise<MessageStructure[]> =>
				ctx.client.messages.list(ctx.channelId, fetchOptions),
		};
	}

	static reactions(ctx: MethodContext<{ channelId: string }>) {
		return {
			add: (messageId: string, emoji: EmojiResolvable) => ctx.client.reactions.add(messageId, ctx.channelId, emoji),
			delete: (messageId: string, emoji: EmojiResolvable, userId = '@me') =>
				ctx.client.reactions.delete(messageId, ctx.channelId, emoji, userId),
			fetch: (
				messageId: string,
				emoji: EmojiResolvable,
				query?: RESTGetAPIChannelMessageReactionUsersQuery,
			): Promise<UserStructure[]> => ctx.client.reactions.fetch(messageId, ctx.channelId, emoji, query),
			purge: (messageId: string, emoji?: EmojiResolvable) =>
				ctx.client.reactions.purge(messageId, ctx.channelId, emoji),
		};
	}

	static pins(ctx: MethodContext<{ channelId: string }>) {
		return {
			fetch: (query?: RESTGetAPIChannelMessagesPinsQuery) => ctx.client.channels.pins(ctx.channelId, query),
			set: (messageId: string, reason?: string) => ctx.client.channels.setPin(messageId, ctx.channelId, reason),
			delete: (messageId: string, reason?: string) => ctx.client.channels.deletePin(messageId, ctx.channelId, reason),
		};
	}

	static transformMessageBody<T>(
		body: MessageCreateBodyRequest | MessageUpdateBodyRequest,
		files: ResolverProps['files'],
		self: UsingClient,
	) {
		const poll = (body as MessageCreateBodyRequest).poll;
		const payload = {
			allowed_mentions: self.options?.allowedMentions,
			...body,
			embeds: body.embeds?.map(x => ('toJSON' in x ? x.toJSON() : x)),
			components: body.components?.map(x => ('toJSON' in x ? x.toJSON() : x)) ?? undefined,
			poll: poll ? (poll instanceof PollBuilder ? poll.toJSON() : poll) : undefined,
		};

		if ('attachments' in body) {
			payload.attachments =
				body.attachments?.map((x, i) => {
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
						id: i.toString(),
						...resolveAttachment(x),
					};
				}) ?? undefined;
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
}

defineLazyProperties(MessagesMethods, {
	messages: channel => MessagesMethods.messages({ client: channel.client, channelId: channel.id }),
	pins: channel => MessagesMethods.pins({ client: channel.client, channelId: channel.id }),
	reactions: channel => MessagesMethods.reactions({ client: channel.client, channelId: channel.id }),
});

export interface TextBaseGuildChannel
	extends ObjectToLower<Omit<APITextChannel, 'type' | 'permission_overwrites' | 'guild_id'>>,
		MessagesMethods {}
@mix(MessagesMethods)
export class TextBaseGuildChannel extends BaseGuildChannel {}

export function channelFrom<T extends APIInteractionDataResolvedChannel>(
	data: T,
	client: UsingClient,
): ResolvedChannel<SeyfertChannelMap[T['type'] & keyof SeyfertChannelMap]>;
export function channelFrom(data: APIChannelBase<ChannelType>, client: UsingClient): AllChannels;
export function channelFrom(data: APIChannelBase<ChannelType>, client: UsingClient): AllChannels {
	let channel: AllChannels;
	switch (data.type) {
		case ChannelType.GuildStageVoice:
			channel = Transformers.StageChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		case ChannelType.GuildMedia:
			channel = Transformers.MediaChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		case ChannelType.DM:
		case ChannelType.GroupDM:
			channel = Transformers.DMChannel(client, data);
			break;
		case ChannelType.GuildForum:
			channel = Transformers.ForumChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		case ChannelType.AnnouncementThread:
		case ChannelType.PrivateThread:
		case ChannelType.PublicThread:
			channel = Transformers.ThreadChannel(client, data);
			break;
		case ChannelType.GuildDirectory:
			channel = Transformers.DirectoryChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		case ChannelType.GuildVoice:
			channel = Transformers.VoiceChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		case ChannelType.GuildText:
			channel = Transformers.TextGuildChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		case ChannelType.GuildCategory:
			channel = Transformers.CategoryChannel(client, data);
			break;
		case ChannelType.GuildAnnouncement:
			channel = Transformers.NewsChannel(client, data as APIGuildChannel<ChannelType>);
			break;
		default: {
			if ('guild_id' in data) {
				channel = Transformers.BaseGuildChannel(client, data as APIGuildChannel<ChannelType>);
			} else {
				channel = Transformers.BaseChannel(client, data);
			}
		}
	}
	if (channel.isGuild() && 'permissions' in data && typeof data.permissions === 'string') {
		const appPermissions =
			'app_permissions' in data && typeof data.app_permissions === 'string'
				? data.app_permissions
				: 'appPermissions' in data
					? (data.appPermissions as unknown)
					: undefined;
		Object.assign(channel, {
			permissions: new PermissionsBitField(BigInt(data.permissions)),
			...(typeof appPermissions === 'string'
				? { appPermissions: new PermissionsBitField(BigInt(appPermissions)) }
				: {}),
		});
	}
	return channel;
}

export interface TopicableGuildChannel extends BaseChannel<ChannelType> {}
export class TopicableGuildChannel extends DiscordBase {
	setTopic(topic: string | null, reason?: string) {
		return this.edit({ topic }, reason);
	}
}

export interface ThreadOnlyMethods extends BaseChannel<ChannelType>, TopicableGuildChannel {}
@mix(TopicableGuildChannel)
export class ThreadOnlyMethods extends DiscordBase {
	setTags(tags: APIGuildForumTag[], reason?: string) {
		return this.edit({ available_tags: tags }, reason);
	}

	setAutoArchiveDuration(duration: ThreadAutoArchiveDuration, reason?: string) {
		return this.edit({ default_auto_archive_duration: duration }, reason);
	}

	setReactionEmoji(emoji: APIGuildForumDefaultReactionEmoji, reason?: string) {
		return this.edit({ default_reaction_emoji: emoji }, reason);
	}

	setSortOrder(sort: SortOrderType, reason?: string) {
		return this.edit({ default_sort_order: sort }, reason);
	}

	setThreadRateLimit(rate: number, reason?: string) {
		return this.edit({ default_thread_rate_limit_per_user: rate }, reason);
	}

	/**
	 * Create a new thread.
	 * @param body After name, at least one of the following properties must be provided: any content of `message` or `files`.
	 * @param reason The reason for creating the thread, shows up on audit logs.
	 * @returns A promise that resolves with the created thread.
	 */
	thread(body: ThreadOnlyCreateBodyRequest, reason?: string): Promise<ThreadChannelStructure> {
		return this.client.channels.thread(this.id, body, reason);
	}
}

export interface VoiceChannelMethods extends BaseChannel<ChannelType> {
	guildId?: string;
}
export class VoiceChannelMethods extends DiscordBase {
	setBitrate(bitrate: number | null, reason?: string) {
		return this.edit({ bitrate }, reason);
	}

	setUserLimit(user_limit: number | null, reason?: string) {
		return this.edit({ user_limit: user_limit ?? 0 }, reason);
	}

	setRTC(rtc_region: string | null, reason?: string) {
		return this.edit({ rtc_region }, reason);
	}

	setVideoQuality(quality: keyof typeof VideoQualityMode, reason?: string) {
		return this.edit({ video_quality_mode: VideoQualityMode[quality] }, reason);
	}

	setVoiceStatus(status: string | null = null, reason?: string) {
		return this.client.channels.setVoiceStatus(this.id, status, reason);
	}

	states(): ReturnCache<VoiceStateStructure[]> {
		if (!this.guildId) return this.cache.adapter.isAsync ? (Promise.resolve([]) as never) : [];
		return fakePromise(
			this.cache.voiceStates?.values(this.guildId) ??
				(this.cache.adapter.isAsync ? (Promise.resolve([]) as never) : []),
		).then(states => {
			return states.filter(state => state.channelId === this.id);
		});
	}

	public async members(force?: boolean): Promise<GuildMemberStructure[]> {
		const states = await this.states();
		return await Promise.all(states.map(state => state.member(force)));
	}
}

export class WebhookGuildMethods extends DiscordBase {
	declare webhooks: ReturnType<typeof WebhookGuildMethods.guild>;

	static guild(ctx: MethodContext<{ guildId: string }>) {
		return {
			list: (): Promise<WebhookStructure[]> => ctx.client.webhooks.listFromGuild(ctx.guildId),
		};
	}
}

defineLazyProperties(WebhookGuildMethods, {
	webhooks: channel => WebhookGuildMethods.guild({ client: channel.client, guildId: channel.id }),
});

export class WebhookChannelMethods extends DiscordBase {
	declare webhooks: ReturnType<typeof WebhookChannelMethods.channel>;

	static channel(ctx: MethodContext<{ channelId: string }>) {
		return {
			list: (): Promise<WebhookStructure[]> => ctx.client.webhooks.listFromChannel(ctx.channelId),
			create: (body: RESTPostAPIChannelWebhookJSONBody, reason?: string): Promise<WebhookStructure> =>
				ctx.client.webhooks.create(ctx.channelId, body, reason),
		};
	}
}

defineLazyProperties(WebhookChannelMethods, {
	webhooks: channel => WebhookChannelMethods.channel({ client: channel.client, channelId: channel.id }),
});

export interface TextGuildChannel
	extends ObjectToLower<Omit<APITextChannel, 'type' | 'permission_overwrites' | 'guild_id'>>,
		BaseGuildChannel,
		TextBaseGuildChannel,
		WebhookChannelMethods {}
@mix(TextBaseGuildChannel, WebhookChannelMethods)
export class TextGuildChannel extends BaseGuildChannel {
	declare type: ChannelType.GuildText;
}

export interface DMChannel extends ObjectToLower<APIDMChannel>, MessagesMethods {}
@mix(MessagesMethods)
export class DMChannel extends BaseNoEditableChannel<ChannelType.DM> {
	declare type: ChannelType.DM;
}
export interface VoiceChannel
	extends ObjectToLower<Omit<APIGuildVoiceChannel, 'permission_overwrites' | 'guild_id'>>,
		Omit<TextGuildChannel, keyof BaseGuildChannel>,
		VoiceChannelMethods,
		WebhookChannelMethods {
	guildId: string;
}
@mix(TextGuildChannel, VoiceChannelMethods)
export class VoiceChannel extends BaseGuildChannel {
	declare type: ChannelType.GuildVoice;
}

export interface StageChannel
	extends ObjectToLower<Omit<APIGuildStageVoiceChannel, 'type' | 'permission_overwrites' | 'guild_id'>>,
		TopicableGuildChannel,
		VoiceChannelMethods {
	guildId: string;
	/** Live stage operations for this stage channel. */
	stage: ReturnType<typeof StageInstance.methods>;
}
@mix(TopicableGuildChannel, VoiceChannelMethods)
export class StageChannel extends BaseGuildChannel {
	declare type: ChannelType.GuildStageVoice;
}

defineLazyProperties(StageChannel, {
	stage: channel => StageInstance.methods({ client: channel.client, channelId: channel.id }),
});

export interface MediaChannel
	extends ObjectToLower<Omit<APIGuildMediaChannel, 'type' | 'permission_overwrites' | 'guild_id'>>,
		ThreadOnlyMethods {}
@mix(ThreadOnlyMethods)
export class MediaChannel extends BaseGuildChannel {
	declare type: ChannelType.GuildMedia;
}

export interface ForumChannel
	extends ObjectToLower<Omit<APIGuildForumChannel, 'permission_overwrites' | 'guild_id'>>,
		Omit<ThreadOnlyMethods, 'type' | 'edit' | 'delete'>,
		WebhookChannelMethods {}
@mix(ThreadOnlyMethods, WebhookChannelMethods)
export class ForumChannel extends BaseGuildChannel {
	declare type: ChannelType.GuildForum;
}

export interface ThreadChannel
	extends ObjectToLower<Omit<APIThreadChannel, 'permission_overwrites' | 'guild_id'>>,
		Omit<TextBaseGuildChannel, 'edit' | 'parentId' | 'delete'> {
	parentId: string;
}
@mix(TextBaseGuildChannel)
export class ThreadChannel extends BaseChannel<
	ChannelType.PublicThread | ChannelType.AnnouncementThread | ChannelType.PrivateThread
> {
	declare type: ChannelType.PublicThread | ChannelType.AnnouncementThread | ChannelType.PrivateThread;

	declare webhooks: ReturnType<typeof WebhookChannelMethods.channel>;

	async join() {
		await this.client.threads.join(this.id);
		return this;
	}

	async leave() {
		await this.client.threads.leave(this.id);
		return this;
	}

	setRatelimitPerUser(rate_limit_per_user: number | null | undefined) {
		return this.edit({ rate_limit_per_user });
	}

	pin(reason?: string) {
		return this.edit({ flags: (this.flags ?? 0) | ChannelFlags.Pinned }, reason);
	}

	unpin(reason?: string) {
		return this.edit({ flags: (this.flags ?? 0) & ~ChannelFlags.Pinned }, reason);
	}

	setTags(applied_tags: string[], reason?: string) {
		/**
		 * The available_tags field can be set when creating or updating a channel.
		 * Which determines which tags can be set on individual threads within the thread's applied_tags field.
		 */
		return this.edit({ applied_tags }, reason);
	}

	setArchived(archived = true, reason?: string) {
		return this.edit({ archived }, reason);
	}

	setAutoArchiveDuration(auto_archive_duration: StringToNumber<`${ThreadAutoArchiveDuration}`>, reason?: string) {
		return this.edit({ auto_archive_duration }, reason);
	}

	setInvitable(invitable = true, reason?: string) {
		return this.edit({ invitable }, reason);
	}

	setLocked(locked = true, reason?: string) {
		return this.edit({ locked }, reason);
	}
}

defineLazyProperties(ThreadChannel, {
	webhooks: thread => WebhookChannelMethods.channel({ client: thread.client, channelId: thread.parentId }),
});

export interface CategoryChannel
	extends ObjectToLower<Omit<APIGuildCategoryChannel, 'permission_overwrites' | 'guild_id'>> {}

export class CategoryChannel extends (BaseGuildChannel as unknown as ToClass<
	Omit<BaseGuildChannel, 'setParent' | 'type'>,
	CategoryChannel
>) {
	declare type: ChannelType.GuildCategory;
}

export interface NewsChannel
	extends ObjectToLower<Omit<APINewsChannel, 'permission_overwrites' | 'guild_id'>>,
		WebhookChannelMethods,
		Omit<TextGuildChannel, keyof BaseGuildChannel> {}
@mix(TextGuildChannel, WebhookChannelMethods)
export class NewsChannel extends BaseGuildChannel {
	declare type: ChannelType.GuildAnnouncement;

	addFollower(webhookChannelId: string, reason?: string) {
		return this.client.guilds.channels.addFollower(this.id, webhookChannelId, reason);
	}
}

export interface DirectoryChannel
	extends ObjectToLower<Omit<APIGuildChannel<ChannelType.GuildDirectory>, 'permission_overwrites' | 'guild_id'>> {
	guildId: string;
}

export class DirectoryChannel extends BaseChannel<ChannelType.GuildDirectory> {}

export type AllGuildChannels =
	| TextGuildChannelStructure
	| VoiceChannelStructure
	| MediaChannelStructure
	| ForumChannelStructure
	| ThreadChannelStructure
	| CategoryChannelStructure
	| NewsChannelStructure
	| DirectoryChannelStructure
	| StageChannelStructure;

export type AllTextableChannels =
	| TextGuildChannelStructure
	| VoiceChannelStructure
	| DMChannelStructure
	| GroupDMChannelStructure
	| NewsChannelStructure
	| ThreadChannelStructure;
export type AllGuildTextableChannels =
	| TextGuildChannelStructure
	| VoiceChannelStructure
	| NewsChannelStructure
	| ThreadChannelStructure;
export type AllGuildVoiceChannels = VoiceChannelStructure | StageChannelStructure;
export type AllNamedChannels =
	| AllGuildChannels
	| BaseGuildChannelStructure
	| (GroupDMChannelStructure & { name: string })
	| (BaseChannelStructure & { name: string });

export type AllChannels =
	| BaseChannelStructure
	| BaseGuildChannelStructure
	| TextGuildChannelStructure
	| DMChannelStructure
	| GroupDMChannelStructure
	| VoiceChannelStructure
	| MediaChannelStructure
	| ForumChannelStructure
	| ThreadChannelStructure
	| CategoryChannelStructure
	| NewsChannelStructure
	| DirectoryChannelStructure
	| StageChannelStructure;

export interface ResolvedChannelPermissions {
	/** Computed permissions for the invoking user in the resolved guild channel. */
	permissions: PermissionsBitField;
	/** Computed permissions for the bot user in the resolved guild channel. */
	appPermissions?: PermissionsBitField;
}

type WithResolvedChannelPermissions<
	T extends AllChannels,
	Permissions extends Partial<ResolvedChannelPermissions>,
> = T extends AllGuildChannels | BaseGuildChannelStructure ? T & Permissions : T;

export type ResolvedChannel<T extends AllChannels = SeyfertChannelMap[keyof SeyfertChannelMap]> =
	WithResolvedChannelPermissions<T, ResolvedChannelPermissions>;

export type MaybeResolvedChannel<T extends AllChannels = SeyfertChannelMap[keyof SeyfertChannelMap]> =
	WithResolvedChannelPermissions<T, Partial<ResolvedChannelPermissions>>;

export type GuildChannelTypes =
	| ChannelType.GuildAnnouncement
	| ChannelType.GuildVoice
	| ChannelType.GuildText
	| ChannelType.GuildStageVoice
	| ChannelType.GuildForum
	| ChannelType.GuildMedia
	| ChannelType.GuildCategory
	| ChannelType.AnnouncementThread
	| ChannelType.PrivateThread
	| ChannelType.PublicThread;
