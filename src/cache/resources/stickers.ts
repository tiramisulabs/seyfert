import type { ReturnCache } from '../..';
import { type StickerStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APISticker } from '../../types';
import { GuildRelatedResource } from './default/guild-related';
import { mapRead } from './default/read';

function buildSticker(raw: APISticker | undefined, client: UsingClient) {
	return raw ? Transformers.Sticker(client, raw) : undefined;
}

function mapStickers(stickers: APISticker[], client: UsingClient): StickerStructure[] {
	const len = stickers.length;
	const out = new Array<StickerStructure>(len);
	for (let i = 0; i < len; i++) out[i] = Transformers.Sticker(client, stickers[i]!);
	return out;
}

export class Stickers extends GuildRelatedResource<any, APISticker> {
	namespace = 'sticker';

	override get(id: string): ReturnCache<StickerStructure | undefined> {
		return mapRead(super.get(id), buildSticker, this.client);
	}

	raw(id: string): ReturnCache<APISticker | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<StickerStructure[]> {
		return mapRead(super.bulk(ids) as APISticker[], mapStickers, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<APISticker[]> {
		return super.bulk(ids);
	}

	override values(guild: '*' | (string & {})): ReturnCache<StickerStructure[]> {
		return mapRead(super.values(guild) as APISticker[], mapStickers, this.client);
	}

	valuesRaw(guild: string): ReturnCache<APISticker[]> {
		return super.values(guild);
	}
}
