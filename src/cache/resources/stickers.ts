import type { ReturnCache } from '../..';
import { type StickerStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APISticker } from '../../types';
import { GuildRelatedResource } from './default/guild-related';

function mapStickers(client: UsingClient, stickers: APISticker[]): StickerStructure[] {
	const len = stickers.length;
	const out = new Array<StickerStructure>(len);
	for (let i = 0; i < len; i++) out[i] = Transformers.Sticker(client, stickers[i]!);
	return out;
}

export class Stickers extends GuildRelatedResource<any, APISticker> {
	namespace = 'sticker';

	override get(id: string): ReturnCache<StickerStructure | undefined> {
		const raw = super.get(id);
		if (raw instanceof Promise) {
			return raw.then(rawSticker => (rawSticker ? Transformers.Sticker(this.client, rawSticker) : undefined)) as never;
		}
		return (raw ? Transformers.Sticker(this.client, raw) : undefined) as ReturnCache<StickerStructure | undefined>;
	}

	raw(id: string): ReturnCache<APISticker | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<StickerStructure[]> {
		const raw = super.bulk(ids) as APISticker[] | Promise<APISticker[]>;
		if (raw instanceof Promise) {
			return raw.then(stickers => mapStickers(this.client, stickers)) as never;
		}
		return mapStickers(this.client, raw) as ReturnCache<StickerStructure[]>;
	}

	bulkRaw(ids: string[]): ReturnCache<APISticker[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<StickerStructure[]> {
		const raw = super.values(guild) as APISticker[] | Promise<APISticker[]>;
		if (raw instanceof Promise) {
			return raw.then(stickers => mapStickers(this.client, stickers)) as never;
		}
		return mapStickers(this.client, raw) as ReturnCache<StickerStructure[]>;
	}

	valuesRaw(guild: string): ReturnCache<APISticker[]> {
		return super.values(guild);
	}
}
