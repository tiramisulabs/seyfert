import type { UsingClient } from '..';
import type { ApplicationEmojiStructure, ApplicationStructure } from '../client';
import type { ApplicationEmojiResolvable, ObjectToLower } from '../common';
import type {
	APIApplication,
	RESTPatchAPIApplicationEmojiJSONBody,
	RESTPatchCurrentApplicationJSONBody,
} from '../types';
import { DiscordBase } from './extra/DiscordBase';

export interface Application extends ObjectToLower<APIApplication> {}

/**
 * Due to current limitations, this is exclusively for the current application.
 */
export class Application extends DiscordBase<APIApplication> {
	constructor(client: UsingClient, data: APIApplication) {
		// override any id for safety
		data.id = client.applicationId;
		super(client, data);
	}
	/**
	 * Fetch the current application.
	 */
	fetch(): Promise<ApplicationStructure> {
		return this.client.applications.fetch();
	}

	/**
	 * Edit the current application.
	 */
	edit(data: RESTPatchCurrentApplicationJSONBody): Promise<ApplicationStructure> {
		return this.client.applications.edit(data);
	}

	/**
	 * Get an activity instance.
	 */
	getActivityInstance(instanceId: string) {
		return this.client.applications.getActivityInstance(instanceId);
	}

	emojis = {
		/**
		 * Get an application emoji.
		 */
		fetch: (id: string): Promise<ApplicationEmojiStructure> => this.client.emojis.application.fetch(id),
		/**
		 * Get the application emojis.
		 */
		list: (): Promise<ApplicationEmojiStructure[]> => this.client.emojis.application.list(),
		/**
		 * Create an application emoji.
		 */
		create: (data: ApplicationEmojiResolvable): Promise<ApplicationEmojiStructure> =>
			this.client.emojis.application.create(data),
		/**
		 * Edit an application emoji.
		 */
		edit: (emojiId: string, body: RESTPatchAPIApplicationEmojiJSONBody): Promise<ApplicationEmojiStructure> =>
			this.client.emojis.application.edit(emojiId, body),
	};
}
