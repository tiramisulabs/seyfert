import type {
	AllGuildVoiceChannels,
	GuildStructure,
	ReturnCache,
	UserStructure,
	UsingClient,
	VoiceStateStructure,
} from '../';
import type { VoiceStateResource } from '../cache/resources/voice-states';
import { type GuildMemberStructure, Transformers } from '../client/transformers';
import { createValidationMetadata, type ObjectToLower, SeyfertError } from '../common';
import type { APIGuildMember, APIVoiceState } from '../types';
import { Base } from './extra/Base';

const RAW_VOICE_MEMBER = Symbol('seyfert.rawVoiceMember');
const BUILT_VOICE_MEMBER = Symbol('seyfert.builtVoiceMember');
type VoiceStateInternal = VoiceState & {
	[RAW_VOICE_MEMBER]?: APIGuildMember;
	[BUILT_VOICE_MEMBER]?: GuildMemberStructure;
};

export interface VoiceState extends Base, ObjectToLower<Omit<VoiceStateResource, 'member'>> {}

export class VoiceState extends Base {
	constructor(client: UsingClient, data: APIVoiceState) {
		super(client);
		if ('member' in data) {
			const { member, ...rest } = data;
			this.__patchThis(rest);
			if (member?.user && data.guild_id) (this as VoiceStateInternal)[RAW_VOICE_MEMBER] = member;
		} else {
			this.__patchThis(data);
		}
	}

	protected get withMember(): GuildMemberStructure | undefined {
		const self = this as VoiceStateInternal;
		if (self[BUILT_VOICE_MEMBER] !== undefined) return self[BUILT_VOICE_MEMBER];
		const raw = self[RAW_VOICE_MEMBER];
		if (!raw?.user) return undefined;
		const built = Transformers.GuildMember(this.client, raw, raw.user, this.guildId);
		self[BUILT_VOICE_MEMBER] = built;
		self[RAW_VOICE_MEMBER] = undefined;
		return built;
	}

	protected set withMember(value: GuildMemberStructure | undefined) {
		const self = this as VoiceStateInternal;
		self[BUILT_VOICE_MEMBER] = value;
		self[RAW_VOICE_MEMBER] = undefined;
	}

	get isMuted() {
		return this.mute || this.selfMute;
	}

	get isDeafened() {
		return this.deaf || this.selfDeaf;
	}

	get isCameraOn() {
		return this.selfVideo;
	}

	get isStreaming() {
		return this.selfStream ?? false;
	}

	get isSuppressed() {
		return this.suppress;
	}

	async member(force?: boolean): Promise<GuildMemberStructure> {
		return (this.withMember = await this.client.members.fetch(this.guildId, this.userId, force));
	}

	user(force?: boolean): Promise<UserStructure> {
		return this.client.users.fetch(this.userId, force);
	}

	channel(mode?: 'rest' | 'flow'): Promise<AllGuildVoiceChannels | undefined>;
	channel(mode: 'cache'): ReturnCache<AllGuildVoiceChannels | undefined>;
	channel(mode: 'cache' | 'rest' | 'flow' = 'flow') {
		if (!this.channelId)
			return mode === 'cache' ? (this.client.cache.adapter.isAsync ? Promise.resolve() : undefined) : Promise.resolve();
		switch (mode) {
			case 'cache':
				return (
					this.client.cache.channels?.get(this.channelId) ||
					(this.client.cache.adapter.isAsync ? (Promise.resolve() as any) : undefined)
				);
			default:
				return this.client.channels.fetch(this.channelId, mode === 'rest');
		}
	}

	async setMute(mute = !this.mute, reason?: string): Promise<GuildMemberStructure> {
		const member = await this.client.members.edit(this.guildId, this.userId, { mute }, reason);
		this.mute = mute;
		return member;
	}

	async setDeaf(deaf = !this.deaf, reason?: string): Promise<GuildMemberStructure> {
		const member = await this.client.members.edit(this.guildId, this.userId, { deaf }, reason);
		this.deaf = deaf;
		return member;
	}

	async setSuppress(suppress = !this.suppress) {
		await this.client.voiceStates.setSuppress(this.guildId, suppress);
		this.suppress = suppress;
	}

	async requestSpeak(date: string | Date = new Date()) {
		const received = date;
		if (typeof date === 'string') date = new Date(date);
		if (Number.isNaN(date.getTime()))
			throw new SeyfertError('INVALID_DATE', {
				metadata: {
					...createValidationMetadata('a valid Date or date string', received, { component: 'VoiceState' }),
					detail: 'Invalid date',
				},
			});
		date = date.toISOString();
		await this.client.voiceStates.requestSpeak(this.guildId, date);
		this.requestToSpeakTimestamp = date;
	}

	disconnect(reason?: string): Promise<GuildMemberStructure> {
		return this.setChannel(null, reason);
	}

	async fetch(force = false): Promise<VoiceStateStructure> {
		const member = this.withMember ?? (await this.member(force));
		return this.client.members.voice(this.guildId, member.id, force);
	}

	async setChannel(channel_id: null | string, reason?: string): Promise<GuildMemberStructure> {
		const member = await this.client.members.edit(this.guildId, this.userId, { channel_id }, reason);
		this.channelId = channel_id;
		return member;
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
}
