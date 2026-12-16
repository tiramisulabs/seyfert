import type {
	AnonymousGuildStructure,
	APIApplication,
	APIUnfurledMediaItem,
	ApiHandler,
	ApiHandlerOptions,
	ApplicationEmojiStructure,
	AttachmentFlags,
	AuditLogEvent,
	CacheListOptions,
	CacheQueries,
	ChannelFlags,
	Client,
	EmbedFlags,
	GuildFeature,
	GuildMember,
	GuildOnboardingStructure,
	GuildWelcomeScreenStructure,
	RESTDeleteRemoveTargetUserResult,
	RESTGetAPIApplicationCommandPermissionsResult,
	RESTGetAPIAuditLogResult,
	RESTGetAPIChannelMemberPermissionsResult,
	RESTGetAPIChannelRolePermissionsResult,
	RESTGetAPIGuildMemberPermissionsResult,
	RESTGetAPIGuildOnboardingResult,
	RESTGetAPIGuildRolePermissionsResult,
	RESTGetAPIInviteResult,
	RESTGetAPIOAuth2CurrentApplicationResult,
	RESTGetAPISKUSubscriptionResult,
	RESTGetAPISKUSubscriptionsResult,
	RESTGetAPIVoiceRegionsResult,
	RESTPatchAPIWebhookWithTokenMessageResult,
	RESTPatchAPIWebhookWithTokenResult,
	RESTPostAPIChannelInviteJSONBody,
	RESTPostAPIChannelInviteResult,
	RESTPostAPIGuildBulkBanResult,
	RESTPostBulkAddTargetUsersResult,
	RESTPostBulkDeleteTargetUsersResult,
	RESTPutAddTargetUserResult,
	RESTPutAPIApplicationCommandPermissionsResult,
	RESTPutAPIChannelPermissionResult,
	RESTPutAPIGuildIncidentActionsResult,
	RESTPutAPIGuildOnboardingResult,
	Snowflake,
	TextGuildChannel,
	UnfurledMediaItemContentScanFlags,
	UnfurledMediaItemFlags,
	VoiceChannel,
} from 'seyfert';
import {
	AutoModerationRule,
	AutoModerationRuleEventType,
	AutoModerationRuleTriggerType,
	BaseChannel,
	BaseGuildMember,
	ChannelType,
	GuildBan,
	GuildEmoji,
	WebhookChannelMethods,
} from 'seyfert';

declare const api: ApiHandler;
declare const client: Client;
declare function expectType<T>(value: T): void;

expectType<Promise<GuildOnboardingStructure>>(client.guilds.onboarding.fetch('guild-id'));

// Application emojis live under client.emojis.application and take no guild ID or audit log reason.
expectType<Promise<ApplicationEmojiStructure[]>>(client.emojis.application.list(true));
expectType<Promise<ApplicationEmojiStructure>>(client.emojis.application.fetch('emoji-id', true));
expectType<Promise<ApplicationEmojiStructure>>(client.emojis.application.edit('emoji-id', { name: 'emoji' }));
expectType<Promise<void>>(client.emojis.application.delete('emoji-id'));
// @ts-expect-error Application emoji edits are not audit logged.
void client.emojis.application.edit('emoji-id', { name: 'emoji' }, 'reason');
expectType<Promise<GuildWelcomeScreenStructure>>(client.guilds.welcome.fetch('guild-id'));
expectType<Promise<RESTGetAPIAuditLogResult>>(client.guilds.audit.fetch('guild-id', { limit: 50 }));
expectType<Promise<RESTGetAPIAuditLogResult>>(client.guilds.audit.fetch('guild-id', { user_id: 'user-id' }));
expectType<Promise<RESTGetAPIAuditLogResult>>(client.guilds.audit.fetch('guild-id', { action_type: 1 as AuditLogEvent }));
expectType<`${AuditLogEvent.ChannelPositionUpdate}`>('16');
expectType<`${AuditLogEvent.RolePositionUpdate}`>('33');
expectType<`${AuditLogEvent.AutoModerationQuarantineUser}`>('146');
expectType<`${AttachmentFlags.ContainsExplicitContent}`>('16');
expectType<`${AttachmentFlags.ContainsGoreContent}`>('64');
expectType<`${AttachmentFlags.ContainsSelfHarmContent}`>('128');
expectType<`${EmbedFlags.ContainsExplicitContent}`>('16');
expectType<`${EmbedFlags.ContainsGoreContent}`>('64');
expectType<`${EmbedFlags.ContainsSelfHarmContent}`>('128');
expectType<`${UnfurledMediaItemContentScanFlags.IsExplicitContent}`>('1');
expectType<`${UnfurledMediaItemContentScanFlags.IsGoreContent}`>('2');
expectType<`${UnfurledMediaItemContentScanFlags.IsSelfHarmContent}`>('4');
expectType<`${UnfurledMediaItemFlags.IsAnimated}`>('1');
expectType<`${ChannelFlags.ChannelObfuscated}`>('131072');
expectType<`${GuildFeature.PruneRequiresAdmin}`>('PRUNE_REQUIRES_ADMIN');
expectType<ReturnType<Client['guilds']['list']>>(client.guilds.list({ shard: 0, with_counts: true }));
expectType<UnfurledMediaItemContentScanFlags | undefined>(
	({} as APIUnfurledMediaItem).content_scan_metadata?.flags,
);
// @ts-expect-error apps only send `url`; received fields stay optional and cannot replace it
expectType<APIUnfurledMediaItem>({ attachment_id: '1' });

expectType<Promise<RESTGetAPIGuildMemberPermissionsResult>>(
	api.proxy.guilds('guild-id').permissions.member('user-id').get(),
);
expectType<Promise<RESTGetAPIGuildRolePermissionsResult>>(api.proxy.guilds('guild-id').permissions.role('role-id').get());
expectType<Promise<RESTGetAPIChannelMemberPermissionsResult>>(
	api.proxy.channels('channel-id').permissions.member('user-id').get({ query: { implicit: false } }),
);
expectType<Promise<RESTGetAPIChannelRolePermissionsResult>>(
	api.proxy.channels('channel-id').permissions.role('role-id').get(),
);
expectType<Promise<RESTPutAPIChannelPermissionResult>>(
	api.proxy.channels('channel-id').permissions('overwrite-id').put({ body: { type: 0 } }),
);
// @ts-expect-error CHANNEL_POSITION_UPDATE must keep Discord's wire value of 16
expectType<`${AuditLogEvent.ChannelPositionUpdate}`>('17');

expectType<Promise<RESTPostAPIGuildBulkBanResult>>(
	api.proxy.guilds('guild-id')['bulk-ban'].post({ body: { user_ids: ['user-id'] } }),
);
expectType<Promise<RESTGetAPIGuildOnboardingResult>>(api.proxy.guilds('guild-id').onboarding.get());
expectType<Promise<RESTPutAPIGuildOnboardingResult>>(
	api.proxy.guilds('guild-id').onboarding.put({ body: {} }),
);
expectType<Promise<RESTPutAPIGuildIncidentActionsResult>>(
	api.proxy.guilds('guild-id')['incident-actions'].put({ body: { dms_disabled_until: null } }),
);
expectType<Promise<RESTGetAPIVoiceRegionsResult>>(api.proxy.voice.regions.get());
expectType<Promise<RESTGetAPIOAuth2CurrentApplicationResult>>(api.proxy.oauth2.applications['@me'].get());
api.proxy.oauth2.applications['@me'].get().then(application => {
	expectType<APIApplication['flags']>(application.flags);
});
expectType<Promise<RESTGetAPISKUSubscriptionsResult>>(
	api.proxy.skus('sku-id').subscriptions.get({ query: { user_id: 'user-id' } }),
);
expectType<Promise<RESTGetAPISKUSubscriptionResult>>(
	api.proxy.skus('sku-id').subscriptions('subscription-id').get(),
);
expectType<Promise<RESTGetAPIInviteResult>>(
	api.proxy.invites('invite-code').get({ query: { with_counts: true } }),
);
expectType<Promise<RESTPutAddTargetUserResult>>(
	api.proxy.invites('invite-code')['target-users']('user-id').put(),
);
expectType<Promise<RESTDeleteRemoveTargetUserResult>>(
	api.proxy.invites('invite-code')['target-users']('user-id').delete(),
);
const readonlyTargetUserIds = ['user-id'] as const;
expectType<Promise<RESTPostBulkAddTargetUsersResult>>(
	api.proxy.invites('invite-code')['target-users']['bulk-add'].post({ body: { user_ids: ['user-id'] } }),
);
expectType<Promise<RESTPostBulkAddTargetUsersResult>>(
	api.proxy.invites('invite-code')['target-users']['bulk-add'].post({ body: { user_ids: readonlyTargetUserIds } }),
);
expectType<Promise<RESTPostBulkDeleteTargetUsersResult>>(
	api.proxy.invites('invite-code')['target-users']['bulk-delete'].post({ body: { user_ids: ['user-id'] } }),
);
expectType<Promise<RESTPostBulkDeleteTargetUsersResult>>(
	api.proxy
		.invites('invite-code')
		['target-users']['bulk-delete'].post({ body: { user_ids: readonlyTargetUserIds } }),
);
const createInviteBody: RESTPostAPIChannelInviteJSONBody = { target_user_ids: ['user-id'] };
expectType<readonly Snowflake[] | undefined>(createInviteBody.target_user_ids);
const readonlyCreateInviteBody: RESTPostAPIChannelInviteJSONBody = { target_user_ids: readonlyTargetUserIds };
expectType<readonly Snowflake[] | undefined>(readonlyCreateInviteBody.target_user_ids);
expectType<Promise<RESTPostAPIChannelInviteResult>>(
	api.proxy.channels('channel-id').invites.post({ body: { target_user_ids: ['user-id'] } }),
);
expectType<Promise<RESTPatchAPIWebhookWithTokenResult>>(
	api.proxy.webhooks('webhook-id')('webhook-token').patch({ body: { name: 'renamed' } }),
);
expectType<Promise<RESTPatchAPIWebhookWithTokenMessageResult>>(
	api.proxy
		.webhooks('webhook-id')('webhook-token')
		.messages('message-id')
		.patch({ body: { content: 'edited' }, query: { thread_id: 'thread-id' } }),
);
expectType<Promise<RESTGetAPIApplicationCommandPermissionsResult>>(
	api.proxy
		.applications('application-id')
		.guilds('guild-id')
		.commands('command-id')
		.permissions.get(),
);
expectType<Promise<RESTPutAPIApplicationCommandPermissionsResult>>(
	api.proxy
		.applications('application-id')
		.guilds('guild-id')
		.commands('command-id')
		.permissions.put({ body: { permissions: [] } }),
);

// @ts-expect-error The Discord endpoint is singular: /guilds/{guild.id}/bulk-ban.
api.proxy.guilds('guild-id')['bulk-bans'].post({ body: { user_ids: ['user-id'] } });
// @ts-expect-error The Discord endpoint is plural: /voice/regions.
api.proxy.voice.region.get();
// @ts-expect-error Invite GET parameters belong in the query string.
api.proxy.invites('invite-code').get({ body: { with_counts: true } });
// @ts-expect-error Bulk-adding target users requires a user_ids body.
api.proxy.invites('invite-code')['target-users']['bulk-add'].post();
// @ts-expect-error Bulk-deleting target users requires a user_ids body.
api.proxy.invites('invite-code')['target-users']['bulk-delete'].post();
// @ts-expect-error target_user_ids must be an array of snowflake strings.
const badCreateInviteBody: RESTPostAPIChannelInviteJSONBody = { target_user_ids: 'user-id' };
// @ts-expect-error SKU subscription list parameters belong in the query string.
api.proxy.skus('sku-id').subscriptions.get({ body: { user_id: 'user-id' } });
// @ts-expect-error The documented individual SKU subscription endpoint has no query parameters.
api.proxy.skus('sku-id').subscriptions('subscription-id').get({ query: { user_id: 'user-id' } });
// @ts-expect-error Modifying a webhook with a token does not accept message query parameters.
api.proxy.webhooks('webhook-id')('webhook-token').patch({ query: { thread_id: 'thread-id' } });
const applicationCommandPermissions = api.proxy
	.applications('application-id')
	.guilds('guild-id')
	.commands('command-id')
	.permissions;
// @ts-expect-error Editing command permissions requires a JSON body.
applicationCommandPermissions.put();

// Cached list options remain compatible with booleans and preserve forced guild inference.
const listOptions: CacheListOptions = { force: false, cacheQuery: true };
client.members.list('guild-id', { after: '9' }, listOptions);
client.bans.list('guild-id', { before: '30' }, listOptions);
client.guilds.list({ limit: 2 }, listOptions);
expectType<Promise<AnonymousGuildStructure[]>>(client.guilds.list({ limit: 2 }, { force: true }));
expectType<Promise<AnonymousGuildStructure[]>>(client.guilds.list({ limit: 2 }, true));
GuildBan.methods({ client, guildId: 'guild-id' }).list({ limit: 2 }, listOptions);
BaseGuildMember.methods({ client, guildId: 'guild-id' }).list({ limit: 2 }, listOptions);
client.members.search('guild-id', { query: 'name' }, listOptions);
client.members.search('guild-id', { query: 'name' }, true);
client.members.search('guild-id', { query: 'name' }, { force: true });
BaseGuildMember.methods({ client, guildId: 'guild-id' }).search({ query: 'name' }, listOptions);
BaseGuildMember.methods({ client, guildId: 'guild-id' }).search({ query: 'name' }, true);
const cacheQueries: CacheQueries = { members: false, memberSearch: false };
client.setServices({ cache: { queries: cacheQueries } });
client.setServices({ cache: { queries: false } });
client.setServices({ cache: { queries: resource => resource !== 'guilds' } });

const restOptions = { token: 'token', timeout: 30_000, bucketSweepInterval: 0 } satisfies ApiHandlerOptions;
expectType<ApiHandlerOptions>(restOptions);
// @ts-expect-error REST timeouts are a number of milliseconds, not a duration string.
expectType<ApiHandlerOptions>({ token: 'token', timeout: '30s' });
// @ts-expect-error bucketSweepInterval is a number of milliseconds, not an on/off toggle.
expectType<ApiHandlerOptions>({ token: 'token', bucketSweepInterval: true });
void api.proxy
	.channels('channel-id')
	.messages.post({ body: { content: 'deadline' }, timeout: 3_000, signal: AbortSignal.timeout(1) });
// @ts-expect-error A per-call timeout is a number of milliseconds.
void api.proxy.channels('channel-id').messages.post({ body: { content: 'deadline' }, timeout: '3s' });
// @ts-expect-error A per-call signal must be an AbortSignal, not its controller.
void api.proxy.channels('channel-id').messages.get({ signal: new AbortController() });
void api.request('GET', '/users/@me', { timeout: 0, signal: new AbortController().signal });

// Shorters for audit-logged routes, and the structure methods over them, take a trailing audit log reason.
declare const member: GuildMember;
declare const voiceChannel: VoiceChannel;
const autoModerationRuleBody = {
	name: 'rule',
	event_type: AutoModerationRuleEventType.MessageSend,
	trigger_type: AutoModerationRuleTriggerType.Keyword,
	actions: [],
};
const emojiImage = { data: 'https://cdn.example/emoji.png', type: 'url' } as const;
client.members.addRole('guild-id', 'member-id', 'role-id', 'reason');
client.members.removeRole('guild-id', 'member-id', 'role-id', 'reason');
member.roles.add('role-id', 'reason');
member.roles.remove('role-id', 'reason');
BaseGuildMember.methods({ client, guildId: 'guild-id' }).addRole('member-id', 'role-id', 'reason');
BaseGuildMember.methods({ client, guildId: 'guild-id' }).removeRole('member-id', 'role-id', 'reason');
client.emojis.create('guild-id', { name: 'emoji', image: emojiImage }, 'reason');
GuildEmoji.methods({ client, guildId: 'guild-id' }).create({ name: 'emoji', image: emojiImage }, 'reason');
expectType<Promise<TextGuildChannel>>(
	client.guilds.channels.create('guild-id', { name: 'channel', type: ChannelType.GuildText }, 'reason'),
);
expectType<Promise<TextGuildChannel>>(
	BaseChannel.allMethods({ client, guildId: 'guild-id' }).create(
		{ name: 'channel', type: ChannelType.GuildText },
		'reason',
	),
);
client.guilds.moderation.create('guild-id', autoModerationRuleBody, 'reason');
AutoModerationRule.methods({ client, guildId: 'guild-id' }).create(autoModerationRuleBody, 'reason');
client.channels.setVoiceStatus('channel-id', null, 'reason');
voiceChannel.setVoiceStatus(null, 'reason');
client.soundboards.create('guild-id', { name: 'sound', sound: 'data:audio/ogg;base64,' }, 'reason');
client.soundboards.edit('guild-id', 'sound-id', { name: 'sound' }, 'reason');
client.webhooks.create('channel-id', { name: 'hook' }, 'reason');
WebhookChannelMethods.channel({ client, channelId: 'channel-id' }).create({ name: 'hook' }, 'reason');
// @ts-expect-error The audit log reason is a trailing string, not an options object.
member.roles.add('role-id', { reason: 'reason' });
