import type { ReturnCache } from '../..';
import { Transformers, type UserStructure } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIUser } from '../../types';
import { BaseResource } from './default/base';

function mapUsers(client: UsingClient, users: APIUser[]): UserStructure[] {
	const len = users.length;
	const out = new Array<UserStructure>(len);
	for (let i = 0; i < len; i++) out[i] = Transformers.User(client, users[i]!);
	return out;
}

export class Users extends BaseResource<any, APIUser> {
	namespace = 'user';

	override get(id: string): ReturnCache<UserStructure | undefined> {
		const raw = super.get(id);
		if (raw instanceof Promise) {
			return raw.then(rawUser => (rawUser ? Transformers.User(this.client, rawUser) : undefined)) as never;
		}
		return (raw ? Transformers.User(this.client, raw) : undefined) as ReturnCache<UserStructure | undefined>;
	}

	raw(id: string): ReturnCache<APIUser | undefined> {
		return super.get(id);
	}

	override bulk(ids: string[]): ReturnCache<UserStructure[]> {
		const raw = super.bulk(ids) as APIUser[] | Promise<APIUser[]>;
		if (raw instanceof Promise) {
			return raw.then(users => mapUsers(this.client, users)) as never;
		}
		return mapUsers(this.client, raw) as ReturnCache<UserStructure[]>;
	}

	bulkRaw(ids: string[]): ReturnCache<APIUser[]> {
		return super.bulk(ids);
	}

	override values(): ReturnCache<UserStructure[]> {
		const raw = super.values() as APIUser[] | Promise<APIUser[]>;
		if (raw instanceof Promise) {
			return raw.then(users => mapUsers(this.client, users)) as never;
		}
		return mapUsers(this.client, raw) as ReturnCache<UserStructure[]>;
	}

	valuesRaw(): ReturnCache<APIUser[]> {
		return super.values();
	}
}
