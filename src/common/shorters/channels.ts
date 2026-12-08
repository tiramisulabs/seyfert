import { CacheFrom } from '../../cache';
import type { Overwrites } from '../../cache/resources/overwrites';
import { type MessageStructure, type ThreadChannelStructure, Transformers } from '../../client/transformers';
import { type AllChannels, BaseChannel, channelFrom, type GuildMember, type GuildRole } from '../../structures';
import { PermissionsBitField } from '../../structures/extra/Permissions';
import type {
	APIChannel,
	APIOverwrite,
	RESTGetAPIChannelMessagesPinsQuery,
	RESTGetAPIChannelMessagesQuery,
	RESTPatchAPIChannelJSONBody,
	RESTPutAPIChannelPermissionJSONBody,
} from '../../types';
import { PermissionFlagsBits } from '../../types';
import { MergeOptions } from '../it/utils';
import type { MakeRequired, OmitInsert, PermissionStrings } from '../types/util';
import type { ThreadCreateBodyRequest } from '../types/write';
import { BaseShorter } from './base';

export class ChannelShorter extends BaseShorter {
	/**
	 * Fetches a channel by its ID.
	 * @param id The ID of the channel to fetch.
	 * @param force Whether to force fetching the channel from the API even if it exists in the cache.
	 * @returns A Promise that resolves to the fetched channel.
	 */
	async fetch(id: string, force?: boolean): Promise<AllChannels> {
		return channelFrom(await this.raw(id, force), this.client);
	}

	async raw(id: string, force?: boolean): Promise<APIChannel> {
		if (!force) {
			const channel = await this.client.cache.channels?.raw(id);
			if (channel) {
				const overwrites = await this.client.cache.overwrites?.raw(id);
				return overwrites
					? ({ ...channel, permission_overwrites: overwrites } as unknown as APIChannel)
					: (channel as APIChannel);
			}
		}

		const channel = await this.client.proxy.channels(id).get();
		await this.client.cache.channels?.patch(
			CacheFrom.Rest,
			id,
			'guild_id' in channel && channel.guild_id ? channel.guild_id : '@me',
			channel,
		);
		if ('permission_overwrites' in channel && channel.permission_overwrites && channel.guild_id) {
			await this.client.cache.overwrites?.set(CacheFrom.Rest, id, channel.guild_id, channel.permission_overwrites);
		}
		return channel as APIChannel;
	}

	/**
	 * Deletes a channel by its ID.
	 * @param id The ID of the channel to delete.
	 * @param optional Optional parameters for the deletion.
	 * @returns A Promise that resolves to the deleted channel.
	 */
	async delete(id: string, optional: ChannelShorterOptionalParams = { guildId: '@me' }): Promise<AllChannels> {
		const options = MergeOptions<MakeRequired<ChannelShorterOptionalParams, 'guildId'>>({ guildId: '@me' }, optional);
		const res = await this.client.proxy.channels(id).delete({ reason: options.reason });
		await this.client.cache.channels?.removeIfNI(BaseChannel.__intent__(options.guildId), res.id, options.guildId);
		return channelFrom(res, this.client);
	}

	/**
	 * Edits a channel by its ID.
	 * @param id The ID of the channel to edit.
	 * @param body The updated channel data.
	 * @param optional Optional parameters for the editing.
	 * @returns A Promise that resolves to the edited channel.
	 */
	async edit(
		id: string,
		body: RESTPatchAPIChannelJSONBody,
		optional: ChannelShorterOptionalParams = {},
	): Promise<AllChannels> {
		const res = await this.client.proxy.channels(id).patch({ body, reason: optional.reason });
		const guildId = 'guild_id' in res && res.guild_id ? res.guild_id : '@me';
		await this.client.cache.channels?.setIfNI(CacheFrom.Rest, BaseChannel.__intent__(guildId), res.id, guildId, res);
		if (body.permission_overwrites && 'permission_overwrites' in res && res.permission_overwrites)
			await this.client.cache.overwrites?.setIfNI(
				CacheFrom.Rest,
				BaseChannel.__intent__(guildId),
				res.id,
				guildId,
				res.permission_overwrites,
			);
		return channelFrom(res, this.client);
	}

	/**
	 * Edits or creates a permission overwrite for a channel.
	 * @param channelId The ID of the channel.
	 * @param overwriteId The ID of the role or member overwrite.
	 * @param body The overwrite payload.
	 * @param optional Optional parameters including guild id and reason.
	 */
	async editOverwrite(
		channelId: string,
		overwriteId: string,
		raw: ChannelShorterOverwriteBody,
		optional: ChannelShorterOptionalParams = { guildId: '@me' },
	) {
		const body = {
			...raw,
			allow: raw.allow ? PermissionsBitField.resolve(raw.allow).toString() : '0',
			deny: raw.deny ? PermissionsBitField.resolve(raw.deny).toString() : '0',
		};
		const options = MergeOptions<MakeRequired<ChannelShorterOptionalParams, 'guildId'>>({ guildId: '@me' }, optional);
		await this.client.proxy.channels(channelId).permissions(overwriteId).put({
			body,
			reason: options.reason,
		});

		if (options.guildId === '@me') return;

		const overwrite: APIOverwrite = {
			allow: body.allow,
			deny: body.deny,
			id: overwriteId,
			type: body.type,
		};
		const cachedOverwrites = (await this.client.cache.overwrites?.raw(channelId)) ?? [];
		const updatedOverwrites = [...cachedOverwrites.filter(current => current.id !== overwriteId), overwrite];

		await this.client.cache.overwrites?.setIfNI(
			CacheFrom.Rest,
			BaseChannel.__intent__(options.guildId),
			channelId,
			options.guildId,
			updatedOverwrites,
		);
	}

	/**
	 * Deletes a permission overwrite from a channel.
	 * @param channelId The ID of the channel.
	 * @param overwriteId The ID of the role or member overwrite.
	 * @param optional Optional parameters including guild id and reason.
	 */
	async deleteOverwrite(
		channelId: string,
		overwriteId: string,
		optional: ChannelShorterOptionalParams = { guildId: '@me' },
	) {
		const options = MergeOptions<MakeRequired<ChannelShorterOptionalParams, 'guildId'>>({ guildId: '@me' }, optional);
		await this.client.proxy.channels(channelId).permissions(overwriteId).delete({ reason: options.reason });

		if (options.guildId === '@me') return;

		const cachedOverwrites = await this.client.cache.overwrites?.raw(channelId);
		if (!cachedOverwrites) return;

		const updatedOverwrites = cachedOverwrites.filter(current => current.id !== overwriteId);

		if (!updatedOverwrites.length) {
			await this.client.cache.overwrites?.removeIfNI(
				BaseChannel.__intent__(options.guildId),
				channelId,
				options.guildId,
			);
			return;
		}

		await this.client.cache.overwrites?.setIfNI(
			CacheFrom.Rest,
			BaseChannel.__intent__(options.guildId),
			channelId,
			options.guildId,
			updatedOverwrites,
		);
	}

	/**
	 * Sends a typing indicator to the channel.
	 * @param id The ID of the channel.
	 * @returns A Promise that resolves when the typing indicator is successfully sent.
	 */
	typing(id: string): Promise<void> {
		return this.client.proxy.channels(id).typing.post();
	}

	async pins(
		channelId: string,
		query?: RESTGetAPIChannelMessagesPinsQuery,
	): Promise<{ hasMore: boolean; items: { pinnedAt: number; message: MessageStructure }[] }> {
		const pins = await this.client.proxy.channels(channelId).messages.pins.get({ query });
		await this.client.cache.messages?.patch(
			CacheFrom.Rest,
			pins.items.map(x => {
				return [x.message.id, x.message];
			}) satisfies [string, any][],
			channelId,
		);
		return {
			hasMore: pins.has_more,
			items: pins.items.map(x => ({
				pinnedAt: Date.parse(x.pinned_at),
				message: Transformers.Message(this.client, x.message),
			})),
		};
	}

	/**
	 * Pins a message in the channel.
	 * @param messageId The ID of the message to pin.
	 * @param channelId The ID of the channel.
	 * @param reason The reason for pinning the message.
	 * @returns A Promise that resolves when the message is successfully pinned.
	 */
	setPin(messageId: string, channelId: string, reason?: string) {
		return this.client.proxy.channels(channelId).messages.pins(messageId).put({ reason });
	}

	/**
	 * Unpins a message in the channel.
	 * @param messageId The ID of the message to unpin.
	 * @param channelId The ID of the channel.
	 * @param reason The reason for unpinning the message.
	 * @returns A Promise that resolves when the message is successfully unpinned.
	 */
	deletePin(messageId: string, channelId: string, reason?: string) {
		return this.client.proxy.channels(channelId).messages.pins(messageId).delete({ reason });
	}

	/**
	 * Creates a new thread in the channel (only guild based channels).
	 * @param channelId The ID of the parent channel.
	 * @param reason The reason for unpinning the message.
	 * @returns A promise that resolves when the thread is succesfully created.
	 */
	async thread(channelId: string, body: ThreadCreateBodyRequest, reason?: string): Promise<ThreadChannelStructure> {
		return this.client.threads.create(channelId, body, reason);
	}

	async memberPermissions(channelId: string, member: GuildMember, checkAdmin = true): Promise<PermissionsBitField> {
		const memberPermissions = await member.fetchPermissions();

		if (checkAdmin && memberPermissions.has([PermissionFlagsBits.Administrator])) {
			return new PermissionsBitField(PermissionsBitField.All);
		}

		const overwrites = await this.overwritesFor(channelId, member);
		const permissions = new PermissionsBitField(memberPermissions.bits);

		permissions.remove([overwrites.everyone?.deny.bits ?? 0n]);
		permissions.add([overwrites.everyone?.allow.bits ?? 0n]);
		permissions.remove(overwrites.roles.length > 0 ? overwrites.roles.map(role => role.deny.bits) : [0n]);
		permissions.add(overwrites.roles.length > 0 ? overwrites.roles.map(role => role.allow.bits) : [0n]);
		permissions.remove([overwrites.member?.deny.bits ?? 0n]);
		permissions.add([overwrites.member?.allow.bits ?? 0n]);
		return permissions;
	}

	async overwritesFor(channelId: string, member: GuildMember) {
		const roleOverwrites: ReturnType<Overwrites['get']> = [];
		let memberOverwrites: NonNullable<ReturnType<Overwrites['get']>>[number] | undefined;
		let everyoneOverwrites: NonNullable<ReturnType<Overwrites['get']>>[number] | undefined;

		const channelOverwrites = (await this.client.cache.overwrites?.get(channelId)) ?? [];

		for (const overwrite of channelOverwrites) {
			if (overwrite.id === member.guildId) {
				everyoneOverwrites = overwrite;
			} else if (member.roles.keys.includes(overwrite.id)) {
				roleOverwrites.push(overwrite);
			} else if (overwrite.id === member.id) {
				memberOverwrites = overwrite;
			}
		}

		return {
			everyone: everyoneOverwrites,
			roles: roleOverwrites,
			member: memberOverwrites,
		};
	}

	async rolePermissions(channelId: string, role: GuildRole, checkAdmin = true): Promise<PermissionsBitField> {
		if (checkAdmin && role.permissions.has([PermissionFlagsBits.Administrator])) {
			return new PermissionsBitField(PermissionsBitField.All);
		}
		const permissions = new PermissionsBitField(role.permissions.bits);
		const channelOverwrites = await this.client.cache.overwrites?.get(channelId);
		if (!channelOverwrites) return permissions;
		const everyoneOverwrites = channelOverwrites.find(x => x.id === role.guildId);
		const roleOverwrites = channelOverwrites.find(x => x.id === role.id);

		permissions.remove([everyoneOverwrites?.deny.bits ?? 0n]);
		permissions.add([everyoneOverwrites?.allow.bits ?? 0n]);
		permissions.remove([roleOverwrites?.deny.bits ?? 0n]);
		permissions.add([roleOverwrites?.allow.bits ?? 0n]);
		return permissions;
	}

	/**
	 * Fetches a member's permissions in a channel as computed by Discord, including their roles and overwrites.
	 * Threads use the overwrites of their parent channel.
	 * @param channelId The ID of the channel.
	 * @param memberId The ID of the member.
	 * @param implicit Whether to clear every permission when `ViewChannel` (or `Connect` for voice and stage channels) is missing. Discord defaults to `true` and never applies it to bots.
	 * @returns A Promise that resolves to the member's channel permissions.
	 */
	async fetchMemberPermissions(channelId: string, memberId: string, implicit?: boolean): Promise<PermissionsBitField> {
		const { permissions } = await this.client.proxy
			.channels(channelId)
			.permissions.member(memberId)
			.get({ query: { implicit } });
		return new PermissionsBitField(BigInt(permissions));
	}

	/**
	 * Fetches a role's permissions in a channel as computed by Discord, combined with `@everyone` and their overwrites.
	 * Other roles and member-specific overwrites are not taken into account.
	 * @param channelId The ID of the channel.
	 * @param roleId The ID of the role.
	 * @param implicit Whether to clear every permission when `ViewChannel` (or `Connect` for voice and stage channels) is missing. Discord defaults to `true`.
	 * @returns A Promise that resolves to the role's channel permissions.
	 */
	async fetchRolePermissions(channelId: string, roleId: string, implicit?: boolean): Promise<PermissionsBitField> {
		const { permissions } = await this.client.proxy
			.channels(channelId)
			.permissions.role(roleId)
			.get({ query: { implicit } });
		return new PermissionsBitField(BigInt(permissions));
	}

	async fetchMessages(channelId: string, query?: RESTGetAPIChannelMessagesQuery): Promise<MessageStructure[]> {
		const result = await this.client.proxy.channels(channelId).messages.get({
			query,
		});
		await this.client.cache.messages?.patch(
			CacheFrom.Rest,
			result.map(x => {
				return [x.id, x];
			}) satisfies [string, any][],
			channelId,
		);
		return result.map(message => Transformers.Message(this.client, message));
	}

	/**
	 * Sets the status of a voice channel.
	 * @param channelId The ID of the voice channel.
	 * @param status The new status, or `null` to clear it.
	 * @param reason The reason for setting the status.
	 */
	setVoiceStatus(channelId: string, status: string | null = null, reason?: string) {
		return this.client.proxy.channels(channelId)['voice-status'].put({ body: { status }, reason });
	}
}

export type ChannelShorterOptionalParams = Partial<{ guildId: (string & {}) | '@me'; reason: string }>;
export type ChannelShorterOverwriteBody = OmitInsert<
	RESTPutAPIChannelPermissionJSONBody,
	'allow' | 'deny',
	{
		allow?: PermissionStrings;
		deny?: PermissionStrings;
	}
>;
