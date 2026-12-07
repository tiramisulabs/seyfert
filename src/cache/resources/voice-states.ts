import type { ReturnCache } from '../..';
import { Transformers, type VoiceStateStructure } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIVoiceState } from '../../types';
import { GuildBasedResource } from './default/guild-based';

function mapVoiceStates(client: UsingClient, states: any[]): VoiceStateStructure[] {
	const result: VoiceStateStructure[] = [];
	for (let i = 0; i < states.length; i++) {
		const state = states[i];
		if (state) result.push(Transformers.VoiceState(client, state));
	}
	return result;
}

export class VoiceStates extends GuildBasedResource<any, APIVoiceState> {
	namespace = 'voice_state';

	override parse(data: any, id: string, guild_id: string) {
		const { member, ...rest } = super.parse(data, id, guild_id);
		return rest;
	}

	override get(memberId: string, guildId: string): ReturnCache<VoiceStateStructure | undefined> {
		const raw = super.get(memberId, guildId);
		if (raw instanceof Promise) {
			return raw.then(state => (state ? Transformers.VoiceState(this.client, state) : undefined)) as never;
		}
		return (raw ? Transformers.VoiceState(this.client, raw) : undefined) as ReturnCache<
			VoiceStateStructure | undefined
		>;
	}

	raw(memberId: string, guildId: string): ReturnCache<APIVoiceState | undefined> {
		return super.get(memberId, guildId);
	}

	override bulk(ids: string[], guild: string): ReturnCache<VoiceStateStructure[]> {
		const raw = super.bulk(ids, guild);
		if (raw instanceof Promise) {
			return raw.then(states => mapVoiceStates(this.client, states)) as never;
		}
		return mapVoiceStates(this.client, raw) as ReturnCache<VoiceStateStructure[]>;
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<APIVoiceState[]> {
		return super.bulk(ids, guild);
	}

	override values(guildId: '*' | (string & {})): ReturnCache<VoiceStateStructure[]> {
		const raw = super.values(guildId);
		if (raw instanceof Promise) {
			return raw.then(states => mapVoiceStates(this.client, states)) as never;
		}
		return mapVoiceStates(this.client, raw) as ReturnCache<VoiceStateStructure[]>;
	}

	valuesRaw(guildId: string): ReturnCache<APIVoiceState[]> {
		return super.values(guildId);
	}
}

export type VoiceStateResource = Omit<APIVoiceState, 'member'> & { guild_id: string };
