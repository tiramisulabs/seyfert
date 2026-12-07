import type { StageInstanceStructure } from '../../client/transformers';
import { Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIStageInstance } from '../../types';
import type { ReturnCache } from '../index';
import { GuildRelatedResource } from './default/guild-related';

function mapStageInstances(client: UsingClient, instances: APIStageInstance[]): StageInstanceStructure[] {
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
		const raw = super.get(id);
		if (raw instanceof Promise) {
			return raw.then(instance =>
				instance ? Transformers.StageInstance(this.client, instance as APIStageInstance) : undefined,
			) as never;
		}
		return (raw ? Transformers.StageInstance(this.client, raw as APIStageInstance) : undefined) as ReturnCache<
			StageInstanceStructure | undefined
		>;
	}

	raw(id: string): ReturnCache<APIStageInstance | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<StageInstanceStructure[]> {
		const raw = super.bulk(ids) as APIStageInstance[] | Promise<APIStageInstance[]>;
		if (raw instanceof Promise) {
			return raw.then(instances => mapStageInstances(this.client, instances)) as never;
		}
		return mapStageInstances(this.client, raw) as ReturnCache<StageInstanceStructure[]>;
	}

	bulkRaw(ids: string[]): ReturnCache<APIStageInstance[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<StageInstanceStructure[]> {
		const raw = super.values(guild) as APIStageInstance[] | Promise<APIStageInstance[]>;
		if (raw instanceof Promise) {
			return raw.then(instances => mapStageInstances(this.client, instances)) as never;
		}
		return mapStageInstances(this.client, raw) as ReturnCache<StageInstanceStructure[]>;
	}

	valuesRaw(guild: string): ReturnCache<APIStageInstance[]> {
		return super.values(guild);
	}
}
