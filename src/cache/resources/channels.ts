import type { UsingClient } from '../../commands';
import { type AllChannels, channelFrom } from '../../structures';
import type { APIChannel } from '../../types';
import type { ReturnCache } from '../index';
import { GuildRelatedResource } from './default/guild-related';

function mapChannels(client: UsingClient, channels: APIChannel[]): AllChannels[] {
	const len = channels.length;
	const out = new Array<AllChannels>(len);
	for (let i = 0; i < len; i++) out[i] = channelFrom(channels[i]!, client);
	return out;
}

export class Channels extends GuildRelatedResource<any, APIChannel> {
	namespace = 'channel';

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
		const raw = super.get(id);
		if (raw instanceof Promise) {
			return raw.then(rawChannel => (rawChannel ? channelFrom(rawChannel, this.client) : undefined)) as never;
		}
		return (raw ? channelFrom(raw, this.client) : undefined) as ReturnCache<AllChannels | undefined>;
	}

	raw(id: string): ReturnCache<Omit<APIChannel, 'permission_overwrites'> | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<ReturnType<typeof channelFrom>[]> {
		const raw = super.bulk(ids);
		if (raw instanceof Promise) {
			return raw.then(channels => mapChannels(this.client, channels)) as never;
		}
		return mapChannels(this.client, raw) as ReturnCache<ReturnType<typeof channelFrom>[]>;
	}

	bulkRaw(ids: string[]): ReturnCache<Omit<APIChannel, 'permission_overwrites'>[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<ReturnType<typeof channelFrom>[]> {
		const raw = super.values(guild);
		if (raw instanceof Promise) {
			return raw.then(channels => mapChannels(this.client, channels)) as never;
		}
		return mapChannels(this.client, raw) as ReturnCache<ReturnType<typeof channelFrom>[]>;
	}

	valuesRaw(guild: string): ReturnCache<Omit<APIChannel, 'permission_overwrites'>[]> {
		return super.values(guild);
	}
}
