import type * as SeyfertRoot from 'seyfert';
import {
	type Adapter,
	type AdapterIncrementOptions,
	type APIApplication,
	type APIBan,
	type APIChannelBase,
	type APIGroupDMChannel,
	type APIInteractionDataResolvedChannel,
	type APIRole,
	type APIRoutes,
	type APIUser,
	ApplicationIntegrationType,
	type ApplicationStructure,
	BaseResource,
	type BotConfig,
	type Cache,
	type CachedEvents,
	type ChannelLink,
	ChannelType,
	type CommandOptionChannel,
	config,
	createValidationMetadata,
	type DMChannelStructure,
	EmbedColors,
	Formatter,
	type GatewayGuildBanModifyDispatchData,
	type GatewayMessageCreateDispatchData,
	type GatewayPresenceClientStatus,
	type GroupDMChannelStructure,
	type HandlerModules,
	type HandlerReloadResult,
	HeadingLevel,
	type HotReloadOptions,
	type HotReloadProgress,
	type HotReloadResult,
	type HttpConfig,
	LabelComponent,
	type LangsHandler,
	type ManagerMessages,
	type ManagerSendCacheResult,
	type MaybeResolvedChannel,
	type MessageData,
	type MessageLink,
	type MessageStructure,
	OAuth2Scopes,
	type OAuth2URLOptions,
	type PresenceUpdateReceiveStatus,
	type PropWhen,
	type RESTDeleteAPICurrentUserApplicationRoleConnectionResult,
	type RESTOAuth2BotAuthorizationQuery,
	type RESTPatchCurrentApplicationJSONBody,
	type ResolvedChannel,
	type SerializedWorkerError,
	type SerializedWorkerValue,
	type SeyfertBuildPlugin,
	SeyfertError,
	type SeyfertErrorCode,
	SeyfertErrorMessages,
	type ShardData,
	type ShardManager,
	type ShardManagerOptions,
	type StructPropState,
	type StructStates,
	seyfertBuildPlugin,
	type TextChannelType,
	type TextGuildChannelStructure,
	type Timestamp,
	TimestampStyle,
	type TopLevelComponents,
	VoiceState,
	type WorkerClient,
	type WorkerClientOptions,
	type WorkerData,
	type WorkerHotReloadHooks,
	type WorkerHotReloadRequestOptions,
	type WorkerInfo,
	type WorkerManager,
	type WorkerManagerOptions,
	type WorkerShardInfo,
} from 'seyfert';

declare function expectType<T>(value: T): void;

declare const legacyAdapter: Omit<Adapter, 'increment'>;
expectType<Adapter>(legacyAdapter);
declare const cacheAdapter: Adapter;
const incrementOptions = { min: 0 } satisfies AdapterIncrementOptions;
if (cacheAdapter.increment) {
	expectType<number | undefined | Promise<number | undefined>>(
		cacheAdapter.increment('guild.guild-id', 'member_count', -1, incrementOptions),
	);
	// @ts-expect-error Counter deltas must be numeric.
	cacheAdapter.increment('guild.guild-id', 'member_count', '1');
	// @ts-expect-error Increment bounds must be numeric.
	cacheAdapter.increment('guild.guild-id', 'member_count', 1, { min: '0' });
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
	? (<T>() => T extends B ? 1 : 2) extends <T>() => T extends A ? 1 : 2
		? true
		: false
	: false;

expectType<true>(true as Equal<Extract<TopLevelComponents, LabelComponent>, LabelComponent>);
expectType<typeof LabelComponent>(LabelComponent);

const rootBotConfig = config.bot({
	token: 'token',
	locations: { base: 'src' },
	intents: ['Guilds'],
});
expectType<BotConfig>(rootBotConfig);
expectType<number>(rootBotConfig.intents);

expectType<SeyfertBuildPlugin>(seyfertBuildPlugin());
declare const glob: Record<string, () => Promise<unknown>>;
expectType<HandlerModules>(glob);
expectType<WorkerClientOptions>({ modules: { commands: glob, components: glob, events: glob, langs: glob } });
// @ts-expect-error Handler modules must be lazy so the loader controls evaluation order.
expectType<HandlerModules>({ './ping.ts': Promise.resolve({}) });

const rootHttpConfig = config.http({
	token: 'token',
	applicationId: 'application-id',
	publicKey: 'public-key',
	locations: { base: 'src' },
});
expectType<HttpConfig>(rootHttpConfig);
expectType<number>(rootHttpConfig.port);

expectType<MessageLink>(Formatter.messageLink('guild-id', 'channel-id', 'message-id'));
expectType<ChannelLink>(Formatter.channelLink('channel-id'));
expectType<Timestamp>(Formatter.timestamp(Date.now()));
expectType<SeyfertErrorCode>(new SeyfertError('INVALID_TOKEN').code);
declare const dynamicSeyfertErrorCode: string;
expectType<SeyfertErrorCode>(new SeyfertError(dynamicSeyfertErrorCode).code);
expectType<string>(SeyfertErrorMessages.INVALID_TOKEN);
expectType<{
	expected: unknown;
	received: unknown;
	receivedType: string;
}>(createValidationMetadata('token', 'bad'));
expectType<number>(EmbedColors.Default);
declare const langsHandler: LangsHandler;
const languageFilesApplied = langsHandler.set([]);
if (languageFilesApplied) expectType<Promise<void>>(languageFilesApplied);
declare const shardManager: ShardManager;
declare const presence: Parameters<ShardManager['setPresence']>[0];
expectType<Promise<void>>(shardManager.setPresence(presence));
expectType<TimestampStyle>(TimestampStyle.RelativeTime);
expectType<HeadingLevel>(HeadingLevel.H1);
expectType<OAuth2URLOptions>({ scopes: [OAuth2Scopes.Bot] });
declare const structState: StructStates;
declare const cachedStructProp: StructPropState<number, 'cached', 'cached'>;
declare const createdProp: PropWhen<'create', number, 'create'>;
declare const missingCreatedProp: PropWhen<'create', number, 'api'>;
expectType<'cached' | 'api' | 'create'>(structState);
expectType<number | undefined>(cachedStructProp);
expectType<number>(createdProp);
expectType<undefined>(missingCreatedProp);
expectType<ShardManagerOptions['intents']>(0);
expectType<WorkerManagerOptions['intents']>(0);
expectType<ShardData>({ resume_seq: null });
expectType<WorkerData['mode']>('threads');
expectType<WorkerInfo>({ shards: [] });
expectType<WorkerShardInfo>({ shardId: 0, workerId: 0, open: false, latency: 0, resumable: false });

declare const workerManager: WorkerManager;
declare const workerClient: WorkerClient;
// App code can follow a hot reload through the client's state and lifecycle hooks.
expectType<'active' | 'standby' | 'stopped'>(workerClient.hotReloadState);
expectType<boolean>(workerClient.isHotReloadReplacement);
const hotReloadHooks: WorkerHotReloadHooks = {
	onActivate: ({ resumed }) => expectType<boolean>(resumed),
	onDrain: async ({ timeout }) => expectType<number>(timeout),
};
expectType<WorkerClientOptions['hotReload']>(hotReloadHooks);
// File reloads report what reloaded and what kept its previous entries; reloadAll keeps its void result.
expectType<Promise<HandlerReloadResult>>(workerClient.components.reloadFiles());
expectType<Promise<HandlerReloadResult>>(workerClient.commands.reloadFiles(false));
expectType<Promise<void>>(workerClient.commands.reloadAll());
const hotReloadOptions: HotReloadOptions = {
	workerIds: [0],
	continueOnError: true,
	onProgress: (event: HotReloadProgress) => expectType<string>(event.stage),
};
expectType<Promise<HotReloadResult>>(workerManager.hotReload(hotReloadOptions));
const workerHotReloadOptions: WorkerHotReloadRequestOptions = { readyTimeout: 30_000, drainTimeout: 5_000 };
expectType<Promise<HotReloadResult>>(workerClient.requestHotReload(workerHotReloadOptions));
// Worker selections can be immutable tuples.
const reloadedWorkers = [0, 1] as const;
expectType<Promise<HotReloadResult>>(workerManager.hotReload({ workerIds: reloadedWorkers }));
expectType<Promise<HotReloadResult>>(workerClient.requestHotReload({ workerIds: reloadedWorkers }));
declare const managerMessage: ManagerMessages;
expectType<string>(managerMessage.type);
expectType<SerializedWorkerValue>({ type: 'record', value: { cause: ['nested', 1, null] } });
expectType<SerializedWorkerError>({
	type: 'error',
	name: 'Error',
	message: 'failed',
	cause: { type: 'record', value: { code: 'nested' } },
});
expectType<ManagerSendCacheResult>({
	type: 'CACHE_RESULT',
	nonce: 'cache-request',
	error: { type: 'error', name: 'Error', message: 'failed' },
});

declare const resolvedChannel: APIInteractionDataResolvedChannel;
expectType<string | undefined>(resolvedChannel.app_permissions);

expectType<APIInteractionDataResolvedChannel>({
	id: 'dm-channel',
	name: null,
	type: ChannelType.DM,
});
expectType<APIInteractionDataResolvedChannel>({
	id: 'guild-channel',
	name: 'general',
	type: ChannelType.GuildText,
	permissions: '0',
	app_permissions: '0',
});

declare const guildChannelStructure: TextGuildChannelStructure;
// @ts-expect-error Resolved permissions are not present on ordinary guild channel structures.
guildChannelStructure.permissions;
// @ts-expect-error Resolved app permissions are not present on ordinary guild channel structures.
guildChannelStructure.appPermissions;

declare const resolvedChannelStructure: ResolvedChannel<TextGuildChannelStructure>;
expectType<bigint>(resolvedChannelStructure.permissions.bits);
expectType<bigint | undefined>(resolvedChannelStructure.appPermissions?.bits);

declare const maybeResolvedChannelStructure: MaybeResolvedChannel<TextGuildChannelStructure>;
expectType<bigint | undefined>(maybeResolvedChannelStructure.permissions?.bits);
expectType<bigint | undefined>(maybeResolvedChannelStructure.appPermissions?.bits);

declare const commandOptionChannelStructure: CommandOptionChannel<ChannelType.GuildText>;
expectType<bigint>(commandOptionChannelStructure.permissions.bits);
expectType<bigint | undefined>(commandOptionChannelStructure.appPermissions?.bits);

declare const dmChannelStructure: DMChannelStructure;
// @ts-expect-error Resolved user permissions are not part of DM channel structures.
dmChannelStructure.permissions;
// @ts-expect-error Resolved app permissions are only provided for channels in guilds where the bot is present.
dmChannelStructure.appPermissions;

declare const resolvedDmChannelStructure: ResolvedChannel<DMChannelStructure>;
// @ts-expect-error Resolving a DM does not add guild permission fields.
resolvedDmChannelStructure.permissions;
// @ts-expect-error Resolving a DM does not add guild app permission fields.
resolvedDmChannelStructure.appPermissions;

declare const maybeResolvedDmChannelStructure: MaybeResolvedChannel<DMChannelStructure>;
// @ts-expect-error Prefix support does not add guild permission fields to DMs.
maybeResolvedDmChannelStructure.permissions;
// @ts-expect-error Prefix support does not add guild app permission fields to DMs.
maybeResolvedDmChannelStructure.appPermissions;

declare const resolvedGroupDmChannelStructure: ResolvedChannel<GroupDMChannelStructure>;
expectType<ChannelType.GroupDM>(resolvedGroupDmChannelStructure.type);
expectType<string | null>(resolvedGroupDmChannelStructure.name);
// @ts-expect-error Resolving a group DM does not add guild permission fields.
resolvedGroupDmChannelStructure.permissions;

declare const anyResolvedChannelStructure: ResolvedChannel;
if (anyResolvedChannelStructure.isGuild()) {
	expectType<bigint>(anyResolvedChannelStructure.permissions.bits);
	expectType<bigint | undefined>(anyResolvedChannelStructure.appPermissions?.bits);
}

// @ts-expect-error Resolved permission fields are not provided for DM channels.
expectType<APIInteractionDataResolvedChannel>({
	id: 'invalid-dm-channel',
	name: null,
	type: ChannelType.DM,
	permissions: '0',
});


expectType<RESTOAuth2BotAuthorizationQuery>({ client_id: 'application-id' });
expectType<RESTOAuth2BotAuthorizationQuery>({
	client_id: 'application-id',
	integration_type: ApplicationIntegrationType.GuildInstall,
});

declare const application: APIApplication;
expectType<string | undefined>(application.flags_new);

declare const applicationStructure: ApplicationStructure;
expectType<string | undefined>(applicationStructure.flagsNew);

// @ts-expect-error flags_new is response-only; application writes continue to use flags.
expectType<RESTPatchCurrentApplicationJSONBody>({ flags_new: '8192' });

declare const gatewayMessage: GatewayMessageCreateDispatchData;
expectType<TextChannelType | undefined>(gatewayMessage.channel_type);

declare const messageStructure: MessageStructure;
expectType<TextChannelType | undefined>(messageStructure.channelType);

declare const clientStatus: GatewayPresenceClientStatus;
expectType<PresenceUpdateReceiveStatus | undefined>(clientStatus.vr);

declare const guildChannel: APIChannelBase<ChannelType.GuildText>;
expectType<string | null | undefined>(guildChannel.application_id);
expectType<string | null | undefined>(guildChannelStructure.applicationId);

declare const groupDM: APIGroupDMChannel;
expectType<string | undefined>(groupDM.application_id);

declare const routes: APIRoutes;
expectType<Promise<RESTDeleteAPICurrentUserApplicationRoleConnectionResult>>(
	routes.users('@me').applications('application-id')['role-connection'].delete(),
);

declare const root: typeof SeyfertRoot;
// @ts-expect-error The plugin runtime that resolves and runs plugins for a client is internal, not root API.
root.resolveClientPlugins;
// @ts-expect-error Plugin lifecycle and hook dispatch are driven by the client, not called by applications.
root.setupClientPlugins;
// @ts-expect-error The unused RequestMethod enum was removed from the root API.
root.RequestMethod;

type SameType<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
declare function assertSame<T extends true>(): void;
type ClientCacheOptions = NonNullable<Parameters<SeyfertRoot.Client['setServices']>[0]['cache']>;
assertSame<SameType<ClientCacheOptions['structures'], SeyfertRoot.CacheStructuresOptions | undefined>>();
assertSame<SameType<SeyfertRoot.CacheStructureResource, 'guilds' | 'channels' | 'roles' | 'overwrites'>>();

// A cache resource's filter receives the same payload type the resource stores.
assertSame<SameType<Parameters<NonNullable<Cache['roles']>['filter']>[0], APIRole>>();
assertSame<SameType<Parameters<NonNullable<Cache['messages']>['filter']>[0], MessageData>>();
assertSame<SameType<Parameters<NonNullable<Cache['bans']>['filter']>[0], GatewayGuildBanModifyDispatchData | APIBan>>();
// Thread list syncs and thread member updates write to the cache.
expectType<CachedEvents[]>(['THREAD_LIST_SYNC', 'THREAD_MEMBERS_UPDATE']);

// Custom resources can still override filter to skip entries.
export class BotlessUsers extends BaseResource<APIUser, APIUser> {
	override filter(data: APIUser) {
		return !data.bot;
	}
}

// Subclasses can still declare the embedded member as a field.
export class CustomVoiceState extends VoiceState {
	protected override withMember: SeyfertRoot.GuildMemberStructure | undefined = undefined;
}
