// Import through the root entrypoint so it initializes before the client barrel cycle reaches this module.
import {
	type ApplicationEmojiStructure,
	type ApplicationStructure,
	type EntitlementStructure,
	Transformers,
} from '../..';
import type {
	APIEntitlement,
	RESTGetAPIEntitlementsQuery,
	RESTPatchAPIApplicationEmojiJSONBody,
	RESTPatchCurrentApplicationJSONBody,
	RESTPostAPIEntitlementBody,
} from '../../types';
import type { ApplicationEmojiResolvable } from '../types/resolvables';
import { BaseShorter } from './base';

export class ApplicationShorter extends BaseShorter {
	/**
	 * Lists the emojis for the application.
	 * @deprecated Use `client.emojis.application.list()` instead.
	 */
	listEmojis(force = false): Promise<ApplicationEmojiStructure[]> {
		return this.client.emojis.application.list(force);
	}

	/**
	 * Gets an emoji for the application.
	 * @deprecated Use `client.emojis.application.fetch()` instead.
	 */
	getEmoji(emojiId: string, force = false): Promise<ApplicationEmojiStructure> {
		return this.client.emojis.application.fetch(emojiId, force);
	}

	/**
	 * Creates a new emoji for the application.
	 * @deprecated Use `client.emojis.application.create()` instead.
	 */
	createEmoji(raw: ApplicationEmojiResolvable): Promise<ApplicationEmojiStructure> {
		return this.client.emojis.application.create(raw);
	}

	/**
	 * Edits an emoji for the application.
	 * @deprecated Use `client.emojis.application.edit()` instead.
	 */
	editEmoji(emojiId: string, body: RESTPatchAPIApplicationEmojiJSONBody): Promise<ApplicationEmojiStructure> {
		return this.client.emojis.application.edit(emojiId, body);
	}

	/**
	 * Deletes an emoji for the application.
	 * @deprecated Use `client.emojis.application.delete()` instead.
	 */
	deleteEmoji(emojiId: string): Promise<void> {
		return this.client.emojis.application.delete(emojiId);
	}

	/**
	 * Lists the entitlements for the application.
	 * @param [query] The query parameters.
	 */
	listEntitlements(query?: RESTGetAPIEntitlementsQuery): Promise<EntitlementStructure[]> {
		return this.client.proxy
			.applications(this.client.applicationId)
			.entitlements.get({ query })
			.then(et => et.map(e => Transformers.Entitlement(this.client, e)));
	}

	/**
	 * Gets one entitlement for the application.
	 *
	 * https://docs.discord.com/developers/resources/entitlement#get-entitlement
	 * @param entitlementId The ID of the entitlement.
	 */
	async fetchEntitlement(entitlementId: string): Promise<EntitlementStructure> {
		const data = await this.client.proxy.applications(this.client.applicationId).entitlements(entitlementId).get();
		return Transformers.Entitlement(this.client, data);
	}

	/**
	 * Consumes an entitlement for the application.
	 *
	 * Only works for consumable one-time purchase SKUs. Discord answers
	 * with 204 on success.
	 *
	 * https://docs.discord.com/developers/resources/entitlement#consume-an-entitlement
	 * @param entitlementId The ID of the entitlement.
	 */
	consumeEntitlement(entitlementId: string) {
		return this.client.proxy.applications(this.client.applicationId).entitlements(entitlementId).consume.post();
	}

	/**
	 * Creates a test entitlement for the application.
	 * @param body The body of the request.
	 */
	createTestEntitlement(body: RESTPostAPIEntitlementBody): Promise<EntitlementStructure> {
		return this.client.proxy
			.applications(this.client.applicationId)
			.entitlements.post({ body })
			.then(et => Transformers.Entitlement(this.client, et as APIEntitlement));
	}

	/**
	 * Deletes a test entitlement for the application.
	 * @param entitlementId The ID of the entitlement.
	 */
	deleteTestEntitlement(entitlementId: string) {
		return this.client.proxy.applications(this.client.applicationId).entitlements(entitlementId).delete();
	}

	/**
	 * Lists the SKUs for the application.
	 *
	 * This keeps the raw REST return. Use
	 * client.monetization.listSKUs() when you want structures with the
	 * SKU helpers instead.
	 *
	 * https://docs.discord.com/developers/resources/sku#list-skus
	 * @returns The SKUs.
	 */
	listSKUs() {
		return this.client.proxy.applications(this.client.applicationId).skus.get();
	}

	async fetch(): Promise<ApplicationStructure> {
		const data = await this.client.proxy.applications('@me').get();
		return Transformers.Application(this.client, data);
	}

	async edit(body: RESTPatchCurrentApplicationJSONBody): Promise<ApplicationStructure> {
		const data = await this.client.proxy.applications('@me').patch({ body });
		return Transformers.Application(this.client, data);
	}

	getActivityInstance(instanceId: string) {
		return this.client.proxy.applications(this.client.applicationId)['activity-instances'](instanceId).get();
	}
}
