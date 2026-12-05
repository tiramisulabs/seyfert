import type { ReturnCache } from '../../cache';
import type { GuildMemberStructure, GuildStructure } from '../../client/transformers';
import type { MakeRequired } from '../../common';
import { InteractionResponseContext } from '../../components/interactioncontext';
import type { EntryPointInteraction } from '../../structures';
import type { BaseContext } from '../basecontext';
import type { ResolvedRegisteredMiddlewares } from '../decorators';
import type { EntryPointCommand } from './entryPoint';
import type { CommandMetadata, ExtendContext, GlobalMetadata, UsingClient } from './shared';

export interface EntryPointContext<in M extends keyof ResolvedRegisteredMiddlewares<M> = never>
	extends BaseContext,
		ExtendContext {}

export class EntryPointContext<
	in M extends keyof ResolvedRegisteredMiddlewares<M> = never,
> extends InteractionResponseContext<EntryPointInteraction> {
	constructor(
		readonly client: UsingClient,
		readonly interaction: EntryPointInteraction,
		readonly shardId: number,
		readonly command: EntryPointCommand,
	) {
		super(client, interaction);
	}

	metadata: CommandMetadata<M> = {} as never;
	globalMetadata: GlobalMetadata = {};

	get fullCommandName() {
		return this.command.name;
	}

	get deferred() {
		return !!this.interaction.deferred;
	}

	me(mode?: 'rest' | 'flow'): Promise<GuildMemberStructure | undefined>;
	me(mode: 'cache'): ReturnCache<GuildMemberStructure | undefined>;
	me(mode: 'cache' | 'rest' | 'flow' = 'flow') {
		if (!this.guildId)
			return mode === 'cache' ? (this.client.cache.adapter.isAsync ? Promise.resolve() : undefined) : Promise.resolve();
		switch (mode) {
			case 'cache':
				return (
					this.client.cache.members?.get(this.client.botId, this.guildId) ||
					(this.client.cache.adapter.isAsync ? (Promise.resolve() as any) : undefined)
				);
			default:
				return this.client.members.fetch(this.guildId, this.client.botId, mode === 'rest');
		}
	}

	isEntryPoint(): this is EntryPointContext<M> {
		return true;
	}

	inGuild(): this is GuildEntryPointContext<M> {
		return !!this.guildId;
	}
}

export interface GuildEntryPointContext<in M extends keyof ResolvedRegisteredMiddlewares<M> = never>
	extends Omit<MakeRequired<EntryPointContext<M>, 'guildId' | 'member'>, 'guild' | 'me'> {
	guild(mode?: 'rest' | 'flow'): Promise<GuildStructure<'cached' | 'api'>>;
	guild(mode: 'cache'): ReturnCache<GuildStructure<'cached'> | undefined>;

	me(mode?: 'rest' | 'flow'): Promise<GuildMemberStructure>;
	me(mode: 'cache'): ReturnCache<GuildMemberStructure | undefined>;
}
