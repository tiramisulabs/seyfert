import type { StageInstanceStructure } from '../../client/transformers';
import { Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIStageInstance } from '../../types';
import type { ReturnCache } from '../index';
import { GuildRelatedResource } from './default/guild-related';
import { mapRead } from './default/read';

function buildStageInstance(raw: APIStageInstance | undefined, client: UsingClient) {
	return raw ? Transformers.StageInstance(client, raw) : undefined;
}

function mapStageInstances(instances: APIStageInstance[], client: UsingClient): StageInstanceStructure[] {
	const len = instances.length;
	const out = new Array<StageInstanceStructure>(len);
	for (let i = 0; i < len; i++) out[i] = Transformers.StageInstance(client, instances[i]!);
	return out;
}

export class StageInstances extends GuildRelatedResource<any, APIStageInstance> {
	namespace = 'stage_instance';

	// Discord addresses instances by channel, so the cache is keyed by
	// channel_id while the payload keeps its own instance id around.
	override parse(data: APIStageInstance, id: string, guild_id: string): APIStageInstance & { guild_id: string } {
		return { ...super.parse(data, id, guild_id), id: data.id, channel_id: id };
	}

	override get(id: string): ReturnCache<StageInstanceStructure | undefined> {
		return mapRead(super.get(id) as APIStageInstance | undefined, buildStageInstance, this.client);
	}

	raw(id: string): ReturnCache<APIStageInstance | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<StageInstanceStructure[]> {
		return mapRead(super.bulk(ids) as APIStageInstance[], mapStageInstances, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<APIStageInstance[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<StageInstanceStructure[]> {
		return mapRead(super.values(guild) as APIStageInstance[], mapStageInstances, this.client);
	}

	valuesRaw(guild: string): ReturnCache<APIStageInstance[]> {
		return super.values(guild);
	}
}
