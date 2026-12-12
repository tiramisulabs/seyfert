import type { ReturnCache } from '../..';
import { Transformers, type UserStructure } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIUser } from '../../types';
import { BaseResource } from './default/base';
import { mapRead } from './default/read';

function buildUser(raw: APIUser | undefined, client: UsingClient) {
	return raw ? Transformers.User(client, raw) : undefined;
}

function mapUsers(users: APIUser[], client: UsingClient): UserStructure[] {
	const len = users.length;
	const out = new Array<UserStructure>(len);
	for (let i = 0; i < len; i++) out[i] = Transformers.User(client, users[i]!);
	return out;
}

export class Users extends BaseResource<any, APIUser> {
	namespace = 'user';

	override get(id: string): ReturnCache<UserStructure | undefined> {
		return mapRead(super.get(id), buildUser, this.client);
	}

	raw(id: string): ReturnCache<APIUser | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<UserStructure[]> {
		return mapRead(super.bulk(ids) as APIUser[], mapUsers, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<APIUser[]> {
		return super.bulk(ids);
	}

	override values(): ReturnCache<UserStructure[]> {
		return mapRead(super.values() as APIUser[], mapUsers, this.client);
	}

	valuesRaw(): ReturnCache<APIUser[]> {
		return super.values();
	}
}
