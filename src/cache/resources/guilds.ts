import { type GuildStructure, Transformers } from '../../client/transformers';
import type { UsingClient } from '../../commands';
import type { APIGuild, GatewayGuildCreateDispatchData } from '../../types';
import type { Cache, CacheFrom, ReturnCache } from '..';
import { bucketKeyOf } from '../adapters/shared';
import type { StructureCache } from '../structure-cache';
import { BaseResource } from './default/base';
import { mapRead } from './default/read';

function buildGuild(raw: APIGuild | undefined, client: UsingClient) {
	return raw ? Transformers.Guild<'cached'>(client, raw) : undefined;
}

function mapGuilds(guilds: APIGuild[], client: UsingClient): GuildStructure<'cached'>[] {
	const len = guilds.length;
	const out = new Array<GuildStructure<'cached'>>(len);
	for (let i = 0; i < len; i++) out[i] = Transformers.Guild<'cached'>(client, guilds[i]!);
	return out;
}

export class Guilds extends BaseResource<any, APIGuild | GatewayGuildCreateDispatchData> {
	namespace = 'guild';

	/** @internal Built guilds reused until their cached entry changes; set from the client cache options. */
	structures?: StructureCache<GuildStructure<'cached'>>;

	override get(id: string): ReturnCache<GuildStructure<'cached'> | undefined> {
		const structures = this.structures;
		const memory = structures?.source(this, 'hashId', BaseResource.prototype.hashId);
		if (memory) {
			const structure = structures!.read(memory, bucketKeyOf(this.namespace, id), buildGuild, this.client);
			return structure as ReturnCache<GuildStructure<'cached'> | undefined>;
		}
		return mapRead(super.get(id), buildGuild, this.client);
	}

	raw(id: string): ReturnCache<(APIGuild & { member_count?: number }) | undefined> {
		return super.get(id);
	}

	/** @internal Uses an atomic adapter capability when available; the gateway queue orders the compatibility path. */
	async incrementMemberCount(from: CacheFrom, id: string, delta: number) {
		// Custom filters need the resulting count, which only the patch path can provide before writing.
		if (this.adapter.increment && this.filter === Guilds.prototype.filter) {
			await this.adapter.increment(this.hashId(id), 'member_count', delta, { min: 0 });
			return;
		}
		const guild = await this.raw(id);
		if (typeof guild?.member_count !== 'number') return;
		await this.patch(from, id, { member_count: Math.max(0, guild.member_count + delta) });
	}

	override bulk(ids: string[]): ReturnCache<GuildStructure<'cached'>[]> {
		return mapRead(super.bulk(ids) as APIGuild[], mapGuilds, this.client);
	}

	bulkRaw(ids: string[]): ReturnCache<(APIGuild & { member_count?: number })[]> {
		return super.bulk(ids);
	}

	override values(): ReturnCache<GuildStructure<'cached'>[]> {
		return mapRead(super.values() as APIGuild[], mapGuilds, this.client);
	}

	valuesRaw(): ReturnCache<(APIGuild & { member_count?: number })[]> {
		return super.values();
	}

	override async remove(id: string) {
		const keysChannels = (await this.cache.channels?.keys(id)) ?? [];
		const channelIds = this.cache.channels
			? keysChannels.map(i => i.slice(this.cache.channels!.namespace.length + 1))
			: [];

		const overwriteKeys = this.cache.overwrites ? ((await this.cache.overwrites.keys(id)) ?? []) : [];
		const messageKeys: string[] = [];

		if (this.cache.messages) {
			const messageEntries = await Promise.allSettled(
				channelIds.map(channelId => this.cache.messages!.keys(channelId)),
			);
			for (const { value } of messageEntries.filter(result => result.status === 'fulfilled')) {
				messageKeys.push(...value);
			}
		}

		await this.cache.adapter.bulkRemove(
			(
				await Promise.all([
					this.cache.members?.keys(id) ?? [],
					this.cache.roles?.keys(id) ?? [],
					keysChannels,
					this.cache.emojis?.keys(id) ?? [],
					this.cache.stickers?.keys(id) ?? [],
					this.cache.voiceStates?.keys(id) ?? [],
					this.cache.presences?.keys(id) ?? [],
					this.cache.stageInstances?.keys(id) ?? [],
					this.cache.bans?.keys(id) ?? [],
				])
			)
				.flat()
				.concat(overwriteKeys, messageKeys),
		);

		await super.remove(id);
	}

	private async _write(from: CacheFrom, id: string, data: any, patch: boolean) {
		const direct = this.cache.getDirectMemoryAdapter(patch);
		if (direct) {
			const membersResource = this.cache.members;
			const usersResource = this.cache.users;
			if ((membersResource || usersResource) && data.members?.length) {
				for (const member of data.members) {
					if (!member.user?.id) continue;
					const userId = member.user.id;
					if (membersResource?.filter(member, userId, id, from)) {
						member.guild_id = id;
						direct.writeEntry(
							membersResource.namespace,
							`${id}.${userId}`,
							membersResource.parse(member, userId, id),
							id,
							userId,
							patch,
						);
					}
					if (usersResource?.filter(member.user, userId, from)) {
						direct.writeEntry(usersResource.namespace, userId, member.user, '', userId, patch);
					}
				}
			}

			const rolesResource = this.cache.roles;
			if (rolesResource && data.roles?.length) {
				for (const role of data.roles) {
					if (!rolesResource.filter(role, role.id, id, from)) continue;
					role.guild_id = id;
					direct.writeEntry(
						rolesResource.namespace,
						role.id,
						rolesResource.parse(role, role.id, id),
						id,
						role.id,
						patch,
					);
				}
			}

			const channelsResource = this.cache.channels;
			const overwritesResource = this.cache.overwrites;
			if ((channelsResource || overwritesResource) && data.channels?.length) {
				for (const channel of data.channels) {
					if (channelsResource?.filter(channel, channel.id, id, from)) {
						direct.writeEntry(
							channelsResource.namespace,
							channel.id,
							channelsResource.parse(channel, channel.id, id),
							id,
							channel.id,
							patch,
						);
					}
					if (
						overwritesResource &&
						channel.permission_overwrites &&
						overwritesResource.filter(channel.permission_overwrites, channel.id, id, from)
					) {
						if (channel.permission_overwrites.length) {
							direct.writeEntry(
								overwritesResource.namespace,
								channel.id,
								overwritesResource.parse(channel.permission_overwrites, channel.id, id),
								id,
								channel.id,
								patch,
							);
						} else if (direct.buckets.get(overwritesResource.namespace)?.has(channel.id)) {
							direct.remove(`${overwritesResource.namespace}.${channel.id}`);
						}
					}
				}
			}

			if (channelsResource && data.threads?.length) {
				for (const thread of data.threads) {
					if (!channelsResource.filter(thread, thread.id, id, from)) continue;
					direct.writeEntry(
						channelsResource.namespace,
						thread.id,
						channelsResource.parse(thread, thread.id, id),
						id,
						thread.id,
						patch,
					);
				}
			}

			const emojisResource = this.cache.emojis;
			if (emojisResource && data.emojis?.length) {
				for (const emoji of data.emojis) {
					if (!emojisResource.filter(emoji, emoji.id, id, from)) continue;
					emoji.guild_id = id;
					direct.writeEntry(
						emojisResource.namespace,
						emoji.id,
						emojisResource.parse(emoji, emoji.id, id),
						id,
						emoji.id,
						patch,
					);
				}
			}

			const stickersResource = this.cache.stickers;
			if (stickersResource && data.stickers?.length) {
				for (const sticker of data.stickers) {
					if (!stickersResource.filter(sticker, sticker.id, id, from)) continue;
					sticker.guild_id = id;
					direct.writeEntry(
						stickersResource.namespace,
						sticker.id,
						stickersResource.parse(sticker, sticker.id, id),
						id,
						sticker.id,
						patch,
					);
				}
			}

			const voiceStatesResource = this.cache.voiceStates;
			if (voiceStatesResource && data.voice_states?.length) {
				for (const voiceState of data.voice_states) {
					if (!voiceStatesResource.filter(voiceState, voiceState.user_id, id, from)) continue;
					voiceState.guild_id = id;
					direct.writeEntry(
						voiceStatesResource.namespace,
						`${id}.${voiceState.user_id}`,
						voiceStatesResource.parse(voiceState, voiceState.user_id, id),
						id,
						voiceState.user_id,
						patch,
					);
				}
			}

			const presencesResource = this.cache.presences;
			if (presencesResource && data.presences?.length) {
				for (const presence of data.presences) {
					if (!presencesResource.filter(presence, presence.user.id, id, from)) continue;
					presence.guild_id = id;
					direct.writeEntry(
						presencesResource.namespace,
						`${id}.${presence.user.id}`,
						presencesResource.parse(presence, presence.user.id, id),
						id,
						presence.user.id,
						patch,
					);
				}
			}

			const stageInstancesResource = this.cache.stageInstances;
			if (stageInstancesResource && data.stage_instances?.length) {
				for (const instance of data.stage_instances) {
					if (!stageInstancesResource.filter(instance, instance.channel_id, id, from)) continue;
					instance.guild_id = id;
					direct.writeEntry(
						stageInstancesResource.namespace,
						instance.channel_id,
						stageInstancesResource.parse(instance, instance.channel_id, id),
						id,
						instance.channel_id,
						patch,
					);
				}
			}

			const {
				voice_states,
				members,
				channels,
				threads,
				presences,
				stage_instances,
				guild_scheduled_events,
				roles,
				emojis,
				stickers,
				guild_hashes,
				...guild
			} = data;

			if (this.filter(guild, id, from)) {
				const guildKey =
					id.startsWith(this.namespace) && id.charCodeAt(this.namespace.length) === 46
						? id.slice(this.namespace.length + 1)
						: id;
				direct.writeEntry(this.namespace, guildKey, guild, '', id, patch);
			}
			return;
		}

		const bulkData: Parameters<Cache['bulkSet']>[0] = [];

		for (const member of data.members ?? []) {
			if (!member.user?.id) {
				continue;
			}
			bulkData.push([from, 'members', member, member.user.id, id]);
			bulkData.push([from, 'users', member.user, member.user.id]);
		}

		for (const role of data.roles ?? []) {
			bulkData.push([from, 'roles', role, role.id, id]);
		}

		const emptyOverwriteIds: string[] = [];
		for (const channel of data.channels ?? []) {
			bulkData.push([from, 'channels', channel, channel.id, id]);
			if (channel.permission_overwrites) {
				if (channel.permission_overwrites.length) {
					bulkData.push([from, 'overwrites', channel.permission_overwrites, channel.id, id]);
				} else if (this.cache.overwrites?.filter(channel.permission_overwrites, channel.id, id, from)) {
					emptyOverwriteIds.push(channel.id);
				}
			}
		}

		for (const thread of data.threads ?? []) {
			bulkData.push([from, 'channels', thread, thread.id, id]);
		}

		for (const emoji of data.emojis ?? []) {
			bulkData.push([from, 'emojis', emoji, emoji.id, id]);
		}

		for (const sticker of data.stickers ?? []) {
			bulkData.push([from, 'stickers', sticker, sticker.id, id]);
		}

		for (const voiceState of data.voice_states ?? []) {
			bulkData.push([from, 'voiceStates', voiceState, voiceState.user_id, id]);
		}

		for (const presence of data.presences ?? []) {
			bulkData.push([from, 'presences', presence, presence.user.id, id]);
		}

		for (const instance of data.stage_instances ?? []) {
			bulkData.push([from, 'stageInstances', instance, instance.channel_id, id]);
		}

		const {
			voice_states,
			members,
			channels,
			threads,
			presences,
			stage_instances,
			guild_scheduled_events,
			roles,
			emojis,
			stickers,
			guild_hashes,
			...guild
		} = data;

		bulkData.push([from, 'guilds', guild, id]);

		if (patch) await this.cache.bulkPatch(bulkData);
		else await this.cache.bulkSet(bulkData);
		if (emptyOverwriteIds.length) {
			await this.cache.overwrites?.remove(emptyOverwriteIds, id);
		}
	}

	override async set(from: CacheFrom, id: string, data: any) {
		await this._write(from, id, data, false);
	}

	override async patch(from: CacheFrom, id: string, data: any) {
		await this._write(from, id, data, true);
	}
}
