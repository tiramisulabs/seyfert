import type { UsingClient } from '../../commands';
import { type AllChannels, channelFrom } from '../../structures';
import type { APIChannel } from '../../types';
import { bucketKeyOf } from '../adapters/shared';
import type { ReturnCache } from '../index';
import type { StructureCache } from '../structure-cache';
import { GuildRelatedResource } from './default/guild-related';
import { mapRead } from './default/read';

function buildChannel(raw: APIChannel | undefined, client: UsingClient) {
	return raw ? channelFrom(raw, client) : undefined;
}

function mapChannels(channels: APIChannel[], client: UsingClient): AllChannels[] {
	const len = channels.length;
	const out = new Array<AllChannels>(len);
	for (let i = 0; i < len; i++) out[i] = channelFrom(channels[i]!, client);
	return out;
}

export class Channels extends GuildRelatedResource<any, APIChannel> {
	namespace = 'channel';

	/** @internal Built channels reused until their cached entry changes; set from the client cache options. */
	structures?: StructureCache<AllChannels>;

	parse(data: APIChannel, id: string, guild_id: string) {
		if (!('permission_overwrites' in data)) return super.parse(data, id, guild_id);
		const { permission_overwrites: _permission_overwrites, ...rest } = data as APIChannel & {
			id?: string;
			guild_id?: string;
			permission_overwrites?: unknown;
		};
		if (!rest.id) rest.id = id;
		rest.guild_id = guild_id;
		return rest;
	}

	override get(id: string): ReturnCache<AllChannels | undefined> {
		const structures = this.structures;
		const memory = structures?.source(this, 'hashId', GuildRelatedResource.prototype.hashId);
		if (memory) {
			const structure = structures!.read(memory, bucketKeyOf(this.namespace, id), buildChannel, this.client);
			return structure as ReturnCache<AllChannels | undefined>;
		}
		return mapRead(super.get(id), buildChannel, this.client);
	}

	raw(id: string): ReturnCache<Omit<APIChannel, 'permission_overwrites'> | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<ReturnType<typeof channelFrom>[]> {
		return mapRead(super.bulk(ids), mapChannels, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<Omit<APIChannel, 'permission_overwrites'>[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<ReturnType<typeof channelFrom>[]> {
		return mapRead(super.values(guild), mapChannels, this.client);
	}

	valuesRaw(guild: string): ReturnCache<Omit<APIChannel, 'permission_overwrites'>[]> {
		return super.values(guild);
	}
}
