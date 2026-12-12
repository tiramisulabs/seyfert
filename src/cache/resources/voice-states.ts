import type { ReturnCache } from '../..';
import { Transformers, type VoiceStateStructure } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIVoiceState } from '../../types';
import { GuildBasedResource } from './default/guild-based';
import { mapRead } from './default/read';

function buildVoiceState(raw: any, client: UsingClient) {
	return raw ? Transformers.VoiceState(client, raw) : undefined;
}

function mapVoiceStates(states: any[], client: UsingClient): VoiceStateStructure[] {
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
		return mapRead(super.get(memberId, guildId), buildVoiceState, this.client);
	}

	raw(memberId: string, guildId: string): ReturnCache<APIVoiceState | undefined> {
		return super.get(memberId, guildId);
	}

	override bulk(ids: string[], guild: string): ReturnCache<VoiceStateStructure[]> {
		return mapRead(super.bulk(ids, guild), mapVoiceStates, this.client);
	}

	bulkRaw(ids: string[], guild: string): ReturnCache<APIVoiceState[]> {
		return super.bulk(ids, guild);
	}

	override values(guildId: '*' | (string & {})): ReturnCache<VoiceStateStructure[]> {
		return mapRead(super.values(guildId), mapVoiceStates, this.client);
	}

	valuesRaw(guildId: string): ReturnCache<APIVoiceState[]> {
		return super.values(guildId);
	}
}

export type VoiceStateResource = Omit<APIVoiceState, 'member'> & { guild_id: string };
