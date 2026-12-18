import { Router } from '../../api';
import type { UsingClient } from '../../commands';
import { assignCamelCase } from '../../common/it/utils';
import { lazyKeysOf } from './lazy';

/** */
export class Base {
	constructor(client: UsingClient) {
		(this as { client: UsingClient }).client = client;
	}

	/**@internal */
	get rest() {
		return this.client.rest;
	}

	/**@internal */
	get cache() {
		return this.client.cache;
	}

	/**@internal */
	get api() {
		const rest = this.rest;
		return Router.prototype.createProxy.call({
			rest,
			noop: () => {
				return;
			},
			createProxy(route?: string[]) {
				return Router.prototype.createProxy.call({ ...this, rest }, route);
			},
		});
	}

	/**@internal */
	protected __patchThis(data: Record<string, any>) {
		return assignCamelCase(this, data, lazyKeysOf(this));
	}

	readonly client!: UsingClient;
}
