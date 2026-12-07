import type { GuildMemberStructure, GuildStructure, ThreadChannelStructure } from '../client';
import type { UsingClient } from '../commands';
import type { CreateInviteFromChannel, GuildSearchMessagesResult } from '../common';
import type { ObjectToLower, StructPropState, StructStates, ToClass } from '../common/types/util';
import type {
	APIGuild,
	APIPartialGuild,
	GatewayGuildCreateDispatchData,
	RESTGetAPIGuildMessagesSearchQuery,
	RESTPatchAPIGuildJSONBody,
} from '../types';
import { AutoModerationRule } from './AutoModerationRule';
import { BaseChannel, WebhookGuildMethods } from './channels';
import { GuildEmoji } from './Emoji';
import { BaseGuild } from './extra/BaseGuild';
import type { DiscordBase } from './extra/DiscordBase';
import { defineLazyProperties } from './extra/lazy';
import { GuildBan } from './GuildBan';
import { GuildCommunityMethods } from './GuildCommunityMethods';
import { GuildMember } from './GuildMember';
import { GuildRole } from './GuildRole';
import { GuildScheduledEvent } from './GuildScheduledEvent';
import { GuildTemplate } from './GuildTemplate';
import { Sticker } from './Sticker';

export interface Guild extends ObjectToLower<Omit<APIGuild, 'stickers' | 'emojis' | 'roles'>>, DiscordBase {}
export class Guild<State extends StructStates = 'api'> extends (BaseGuild as unknown as ToClass<
	Omit<BaseGuild, keyof ObjectToLower<APIPartialGuild>>,
	Guild
>) {
	joinedAt!: StructPropState<number, State, 'create'>;
	memberCount!: StructPropState<number, State, 'create'>;
	large!: StructPropState<boolean, State, 'create'>;
	unavailable?: StructPropState<boolean, State, 'create'>;

	constructor(client: UsingClient, data: APIGuild | GatewayGuildCreateDispatchData) {
		super(client, data);

		if ('joined_at' in data) {
			this.joinedAt = Date.parse(data.joined_at) as never;
			this.memberCount = data.member_count as never;
			this.large = data.large as never;
			this.unavailable = data.unavailable as never;
		}
	}

	declare webhooks: ReturnType<typeof WebhookGuildMethods.guild>;

	get maxStickers(): MaxStickers {
		switch (this.premiumTier) {
			case 1:
				return 15;
			case 2:
				return 30;
			case 3:
				return 60;
			default:
				return 5;
		}
	}

	get maxEmojis(): MaxEmojis {
		switch (this.premiumTier) {
			case 1:
				return 100;
			case 2:
				return 150;
			case 3:
				return 250;
			default:
				return 50;
		}
	}

	async fetchOwner(force = false): Promise<GuildMemberStructure | null> {
		// For no reason, discord has some guilds without owner... 🤓
		if (!this.ownerId) {
			return null;
		}
		return this.members.fetch(this.ownerId, force);
	}

	listActiveThreads(force = false): Promise<ThreadChannelStructure[]> {
		return this.client.threads.listGuildActive(this.id, force);
	}

	declare templates: ReturnType<typeof GuildTemplate.methods>;
	declare stickers: ReturnType<typeof Sticker.methods>;
	declare members: ReturnType<typeof GuildMember.methods>;
	declare moderationRules: ReturnType<typeof AutoModerationRule.methods>;
	declare roles: ReturnType<typeof GuildRole.methods>;
	declare channels: ReturnType<typeof BaseChannel.allMethods>;
	declare emojis: ReturnType<typeof GuildEmoji.methods>;
	declare bans: ReturnType<typeof GuildBan.methods>;
	declare events: ReturnType<typeof GuildScheduledEvent.methods>;
	declare community: ReturnType<typeof GuildCommunityMethods>;

	edit(body: RESTPatchAPIGuildJSONBody, reason?: string): Promise<GuildStructure<'api'>> {
		return this.client.guilds.edit(this.id, body, reason);
	}

	searchMessages(query?: RESTGetAPIGuildMessagesSearchQuery, wait?: boolean): Promise<GuildSearchMessagesResult> {
		return this.client.guilds.searchMessages(this.id, query, wait);
	}

	declare invites: ReturnType<typeof guildInvites>;
}

function guildInvites(guild: Guild) {
	return {
		list: () => guild.client.invites.guilds.list(guild.id),
		create: (data: CreateInviteFromChannel) => guild.client.invites.channels.create(data),
		delete: (code: string, reason?: string) => guild.client.invites.delete(code, reason),
	};
}

defineLazyProperties(Guild, {
	webhooks: guild => WebhookGuildMethods.guild({ client: guild.client, guildId: guild.id }),
	templates: guild => GuildTemplate.methods({ client: guild.client, guildId: guild.id }),
	stickers: guild => Sticker.methods({ client: guild.client, guildId: guild.id }),
	members: guild => GuildMember.methods({ client: guild.client, guildId: guild.id }),
	moderationRules: guild => AutoModerationRule.methods({ client: guild.client, guildId: guild.id }),
	roles: guild => GuildRole.methods({ client: guild.client, guildId: guild.id }),
	channels: guild => BaseChannel.allMethods({ client: guild.client, guildId: guild.id }),
	emojis: guild => GuildEmoji.methods({ client: guild.client, guildId: guild.id }),
	bans: guild => GuildBan.methods({ client: guild.client, guildId: guild.id }),
	events: guild => GuildScheduledEvent.methods({ client: guild.client, guildId: guild.id }),
	community: guild => GuildCommunityMethods({ client: guild.client, guildId: guild.id }),
	invites: guildInvites,
});

/** Maximun custom guild emojis per level */
export type MaxEmojis = 50 | 100 | 150 | 250;

/** Maximun custom guild stickers per level */
export type MaxStickers = 5 | 15 | 30 | 60;
