import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vitest';
import {
	type AdapterRelationship,
	ApiHandler,
	Embed,
	LimitedCollection,
	LimitedMemoryAdapter,
	MemoryAdapter,
	PermissionFlagsBits,
	PollBuilder,
	PollLayoutType,
} from '../lib';
import { Bucket } from '../src/api/bucket';
import { calculateShardId } from '../src/common/it/utils';
import { PermissionsBitField } from '../src/structures/extra/Permissions';

const FC_SEED = Number(process.env.FC_SEED ?? 42);
const FC_RUNS = (numRuns: number) => ({ numRuns, seed: FC_SEED });

const ALL_PERMISSION_KEYS = Object.keys(PermissionFlagsBits) as (keyof typeof PermissionFlagsBits)[];
const NON_ADMIN_KEYS = ALL_PERMISSION_KEYS.filter(key => key !== 'Administrator');
const nonAdminKeyArb = fc.constantFrom(...NON_ADMIN_KEYS);
const maskOf = (keys: readonly (keyof typeof PermissionFlagsBits)[]) =>
	keys.reduce((acc, key) => acc | PermissionFlagsBits[key], 0n);

const snowflakeArb = fc.bigInt({ min: 100000000000000000n, max: 999999999999999999n }).map(n => n.toString());

describe('core property invariants', () => {
	test('PermissionsBitField satisfies bit algebra, Administrator override, and key/value round-trips', async () => {
		await fc.assert(
			fc.property(
				fc.uniqueArray(nonAdminKeyArb, { maxLength: 10 }),
				fc.uniqueArray(nonAdminKeyArb, { maxLength: 10 }),
				fc.boolean(),
				(initial, extra, hasAdmin) => {
					const seed: (keyof typeof PermissionFlagsBits)[] = hasAdmin ? [...initial, 'Administrator'] : initial;
					const expectedInitialMask = maskOf(seed);
					const perms = new PermissionsBitField(seed);

					expect(perms.bits).toBe(expectedInitialMask);
					for (const key of ALL_PERMISSION_KEYS) {
						const bitPresent = seed.includes(key);
						expect(perms.strictHas(key)).toBe(bitPresent);
						expect(perms.has(key)).toBe(hasAdmin || bitPresent);
					}

					expect(new PermissionsBitField(perms.keys()).bits).toBe(expectedInitialMask);

					const expectedAfterAdd = expectedInitialMask | maskOf(extra);
					perms.add(extra);
					expect(perms.bits).toBe(expectedAfterAdd);
					perms.add(extra);
					expect(perms.bits).toBe(expectedAfterAdd);

					const missing = perms.missings(ALL_PERMISSION_KEYS);
					const expectedMissing = ALL_PERMISSION_KEYS.filter(
						k => (expectedAfterAdd & PermissionFlagsBits[k]) !== PermissionFlagsBits[k],
					).map(k => PermissionFlagsBits[k]);
					expect(missing).toEqual(expectedMissing);

					const toRemove = extra.filter(k => !seed.includes(k));
					const expectedAfterRemove = expectedAfterAdd & ~maskOf(toRemove);
					perms.remove(toRemove);
					expect(perms.bits).toBe(expectedAfterRemove);
					expect(perms.bits).toBe(expectedInitialMask);
				},
			),
			FC_RUNS(150),
		);
	});

	test('PermissionsBitField rejects negative numbers, negative bigints, and non-numeric unknown strings', async () => {
		await fc.assert(
			fc.property(
				fc.oneof(
					fc.integer({ max: -1 }),
					fc.bigInt({ max: -1n }),
					fc.string({ minLength: 1, maxLength: 16 }).filter(s => !/^\d+$/.test(s) && !(s in PermissionFlagsBits)),
				),
				bad => {
					expect(() => new PermissionsBitField(bad as never)).toThrow(TypeError);
				},
			),
			FC_RUNS(100),
		);
	});

	test('LimitedCollection preserves capacity, FIFO eviction, and onDelete callbacks', async () => {
		type Op =
			| { type: 'set'; key: string; value: number }
			| { type: 'get'; key: string }
			| { type: 'delete'; key: string };

		const keyArb = fc.constantFrom('k0', 'k1', 'k2', 'k3', 'k4', 'k5');
		const opArb: fc.Arbitrary<Op> = fc.oneof(
			fc.record({ type: fc.constant('set' as const), key: keyArb, value: fc.integer({ min: 0, max: 1000 }) }),
			fc.record({ type: fc.constant('get' as const), key: keyArb }),
			fc.record({ type: fc.constant('delete' as const), key: keyArb }),
		);

		await fc.assert(
			fc.property(fc.integer({ min: 0, max: 4 }), fc.array(opArb, { maxLength: 40 }), (limit, ops) => {
				const deleted: [string, number][] = [];
				const expectedDeleted: [string, number][] = [];
				const col = new LimitedCollection<string, number>({
					limit,
					onDelete: (k, v) => deleted.push([k, v]),
				});
				const model = new Map<string, number>();

				for (const op of ops) {
					if (op.type === 'set') {
						const retained = col.set(op.key, op.value);
						expect(retained).toBe(limit >= 1);
						if (limit > 0) {
							model.set(op.key, op.value);
							while (model.size > limit) {
								const oldest = model.keys().next().value!;
								expectedDeleted.push([oldest, model.get(oldest)!]);
								model.delete(oldest);
							}
						}
					} else if (op.type === 'get') {
						expect(col.get(op.key)).toBe(model.get(op.key));
					} else {
						const removed = col.delete(op.key);
						const had = model.has(op.key);
						expect(removed).toBe(had);
						if (had) {
							expectedDeleted.push([op.key, model.get(op.key)!]);
							model.delete(op.key);
						}
					}

					expect(col.size).toBeLessThanOrEqual(limit);
					expect(col.size).toBe(model.size);
					for (const [k, v] of model) {
						expect(col.has(k)).toBe(true);
						expect(col.raw(k)?.value).toBe(v);
					}
				}

				expect(deleted).toEqual(expectedDeleted);
			}),
			FC_RUNS(150),
		);
	});

	test('MemoryAdapter and unbounded LimitedMemoryAdapter stay behaviorally equivalent under atomic ops', async () => {
		type AdapterOp =
			| { type: 'setMember'; guild: string; id: string; nick: string }
			| { type: 'patchMember'; guild: string; id: string; nick: string }
			| { type: 'removeMember'; guild: string; id: string }
			| { type: 'setRole'; roleKey: 'r1' | 'r2' | 'r3' | 'r4'; name: string }
			| { type: 'removeRole'; roleKey: 'r1' | 'r2' | 'r3' | 'r4' }
			| { type: 'setMessage'; msgKey: 'm1' | 'm2' | 'm3' | 'm4'; content: string }
			| { type: 'removeMessage'; msgKey: 'm1' | 'm2' | 'm3' | 'm4' }
			| { type: 'clearGuildMembers'; guild: string };

		const ROLE_OWNER = { r1: 'g1', r2: 'g1', r3: 'g2', r4: 'g2' } as const;
		const MSG_OWNER = {
			m1: { guild: 'g1', channel: 'c1' },
			m2: { guild: 'g1', channel: 'c2' },
			m3: { guild: 'g2', channel: 'c3' },
			m4: { guild: 'g2', channel: 'c4' },
		} as const;

		const guildArb = fc.constantFrom('g1', 'g2');
		const idArb = fc.constantFrom('1', '2', '3', '4');
		const roleKeyArb = fc.constantFrom('r1' as const, 'r2' as const, 'r3' as const, 'r4' as const);
		const msgKeyArb = fc.constantFrom('m1' as const, 'm2' as const, 'm3' as const, 'm4' as const);
		const opArb: fc.Arbitrary<AdapterOp> = fc.oneof(
			fc.record({
				type: fc.constant('setMember' as const),
				guild: guildArb,
				id: idArb,
				nick: fc.string({ maxLength: 10 }),
			}),
			fc.record({
				type: fc.constant('patchMember' as const),
				guild: guildArb,
				id: idArb,
				nick: fc.string({ maxLength: 10 }),
			}),
			fc.record({ type: fc.constant('removeMember' as const), guild: guildArb, id: idArb }),
			fc.record({ type: fc.constant('setRole' as const), roleKey: roleKeyArb, name: fc.string({ maxLength: 10 }) }),
			fc.record({ type: fc.constant('removeRole' as const), roleKey: roleKeyArb }),
			fc.record({
				type: fc.constant('setMessage' as const),
				msgKey: msgKeyArb,
				content: fc.string({ maxLength: 10 }),
			}),
			fc.record({ type: fc.constant('removeMessage' as const), msgKey: msgKeyArb }),
			fc.record({ type: fc.constant('clearGuildMembers' as const), guild: guildArb }),
		);

		await fc.assert(
			fc.property(fc.array(opArb, { maxLength: 35 }), ops => {
				const mem = new MemoryAdapter();
				const lim = new LimitedMemoryAdapter();

				const apply = (adapter: MemoryAdapter<unknown> | LimitedMemoryAdapter<unknown>, op: AdapterOp) => {
					switch (op.type) {
						case 'setMember': {
							const rel: AdapterRelationship = [`member.${op.guild}`, op.id];
							adapter.set(`member.${op.guild}.${op.id}`, { id: op.id, guild_id: op.guild, nick: op.nick }, rel);
							break;
						}
						case 'patchMember': {
							const rel: AdapterRelationship = [`member.${op.guild}`, op.id];
							adapter.patch(`member.${op.guild}.${op.id}`, { nick: op.nick }, rel);
							break;
						}
						case 'removeMember':
							// Rely on Adapter.remove() atomicity without masking it with a redundant removeToRelationship().
							adapter.remove(`member.${op.guild}.${op.id}`);
							break;
						case 'setRole': {
							const guild = ROLE_OWNER[op.roleKey];
							const rel: AdapterRelationship = [`role.${guild}`, op.roleKey];
							adapter.set(`role.${op.roleKey}`, { id: op.roleKey, guild_id: guild, name: op.name }, rel);
							break;
						}
						case 'removeRole':
							adapter.remove(`role.${op.roleKey}`);
							break;
						case 'setMessage': {
							const { guild, channel } = MSG_OWNER[op.msgKey];
							const rel: AdapterRelationship = [`message.${channel}`, op.msgKey];
							adapter.set(
								`message.${op.msgKey}`,
								{ id: op.msgKey, guild_id: guild, channel_id: channel, content: op.content },
								rel,
							);
							break;
						}
						case 'removeMessage':
							adapter.remove(`message.${op.msgKey}`);
							break;
						case 'clearGuildMembers':
							adapter.removeRelationship(`member.${op.guild}`);
							break;
					}
				};

				for (const op of ops) {
					apply(mem, op);
					apply(lim, op);

					for (const g of ['g1', 'g2']) {
						expect(lim.getToRelationship(`member.${g}`).sort()).toEqual(mem.getToRelationship(`member.${g}`).sort());
						expect(lim.count(`member.${g}`)).toBe(mem.count(`member.${g}`));
						expect(lim.getToRelationship(`role.${g}`).sort()).toEqual(mem.getToRelationship(`role.${g}`).sort());
						for (const id of ['1', '2', '3', '4']) {
							expect(lim.get(`member.${g}.${id}`)).toEqual(mem.get(`member.${g}.${id}`));
						}
					}
					for (const c of ['c1', 'c2', 'c3', 'c4']) {
						expect(lim.getToRelationship(`message.${c}`).sort()).toEqual(mem.getToRelationship(`message.${c}`).sort());
					}
					for (const roleKey of ['r1', 'r2', 'r3', 'r4']) {
						expect(lim.get(`role.${roleKey}`)).toEqual(mem.get(`role.${roleKey}`));
					}
					for (const msgKey of ['m1', 'm2', 'm3', 'm4']) {
						expect(lim.get(`message.${msgKey}`)).toEqual(mem.get(`message.${msgKey}`));
					}
				}
			}),
			FC_RUNS(100),
		);
	});

	test('LimitedMemoryAdapter never exceeds per-resource limits and leaves no dangling keyToStorage entries', async () => {
		const MSG_OWNER = {
			m1: { guild: 'g1', channel: 'c1' },
			m2: { guild: 'g1', channel: 'c2' },
			m3: { guild: 'g1', channel: 'c1' },
			m4: { guild: 'g2', channel: 'c3' },
			m5: { guild: 'g2', channel: 'c4' },
		} as const;

		await fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 3 }),
				fc.array(
					fc.record({
						id: fc.constantFrom('m1' as const, 'm2' as const, 'm3' as const, 'm4' as const, 'm5' as const),
						content: fc.string({ maxLength: 8 }),
					}),
					{ maxLength: 25 },
				),
				(limit, writes) => {
					const adapter = new LimitedMemoryAdapter({ message: { limit } });
					for (const w of writes) {
						const { guild, channel } = MSG_OWNER[w.id];
						adapter.set(`message.${w.id}`, { id: w.id, guild_id: guild, channel_id: channel, content: w.content }, [
							`message.${channel}`,
							w.id,
						]);

						for (const bucket of adapter.storage.values()) {
							expect(bucket.size).toBeLessThanOrEqual(limit);
						}
						for (const [key, index] of adapter.keyToStorage) {
							const storage = Array.isArray(index) ? index[0] : index;
							expect(storage.has(key)).toBe(true);
						}
					}
				},
			),
			FC_RUNS(100),
		);
	});

	test('REST Bucket enforces rate-limit resets, post-enqueue cancellations, and full drain under fake timers', async () => {
		vi.useFakeTimers();
		try {
			await fc.assert(
				fc.property(
					fc.integer({ min: 1, max: 3 }),
					fc.integer({ min: 20, max: 120 }),
					fc.array(
						fc.record({
							cancelAfterPush: fc.boolean(),
							unshift: fc.boolean(),
							triggerResetAfter: fc.boolean(),
						}),
						{ minLength: 1, maxLength: 14 },
					),
					(limit, resetWindowMs, tasks) => {
						vi.setSystemTime(1_700_000_000_000);
						const bucket = new Bucket(limit);
						bucket.reset = Date.now() + resetWindowMs;
						bucket.resetAfter = Math.max(10, Math.floor(resetWindowMs / 2));

						const executed: number[] = [];
						const expectedOrder: number[] = [];
						const pending: (() => void)[] = [];
						let inFlight = 0;

						let holdFirst = true;
						const entries = tasks.map((task, idx) => ({
							task,
							entry: {
								cancelled: false,
								next(done: () => void, resolve: (data: unknown) => void) {
									inFlight++;
									expect(inFlight).toBe(1);
									expect(bucket.remaining).toBeGreaterThanOrEqual(0);
									executed.push(idx);
									const finish = () => {
										inFlight--;
										resolve(idx);
										done();
									};
									if (holdFirst) {
										holdFirst = false;
										pending.push(finish);
									} else {
										finish();
									}
								},
								resolve: () => {},
								reject: () => {},
							},
						}));

						// First entry starts immediately and holds the slot while subsequent entries enqueue.
						expectedOrder.push(0);
						bucket.push(entries[0]!.entry, false);

						for (let i = 1; i < entries.length; i++) {
							const { task, entry } = entries[i]!;
							bucket.push(entry, task.unshift);
							if (task.cancelAfterPush) {
								// Cancel AFTER enqueueing to exercise Bucket.dropCancelled() on real queued items.
								entry.cancelled = true;
							} else if (task.unshift) {
								expectedOrder.splice(1, 0, i);
							} else {
								expectedOrder.push(i);
							}
						}

						if (tasks[0]!.triggerResetAfter) bucket.triggerResetAfter();

						while (pending.length > 0) pending.shift()!();
						vi.runAllTimers();

						expect(executed).toEqual(expectedOrder);
						expect(bucket.queue).toHaveLength(0);
						expect(bucket.processing).toBe(false);
						expect(bucket.remaining).toBeGreaterThanOrEqual(0);
						expect(inFlight).toBe(0);
					},
				),
				FC_RUNS(100),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	test('PollBuilder and Embed preserve caller input, emit valid wire payloads, and round-trip through toJSON()', async () => {
		const nonEmptyTextArb = fc.string({ minLength: 1, maxLength: 40 });

		await fc.assert(
			fc.property(
				nonEmptyTextArb,
				nonEmptyTextArb,
				fc.array(nonEmptyTextArb, { minLength: 1, maxLength: 5 }),
				fc.integer({ min: 1, max: 168 }),
				fc.boolean(),
				(initialQuestion, nextQuestion, answers, duration, multiselect) => {
					const input = {
						question: { text: initialQuestion },
						answers: [{ poll_media: { text: 'initial-answer' } }],
					};
					const snapshot = structuredClone(input);

					const builder = new PollBuilder(input)
						.setQuestion({ text: nextQuestion })
						.setAnswers(answers.map(text => ({ text })))
						.setDuration(duration)
						.allowMultiselect(multiselect);

					expect(input).toEqual(snapshot);

					const json = builder.toJSON();
					expect(json).toEqual({
						question: { text: nextQuestion, emoji: undefined },
						answers: answers.map(text => ({ poll_media: { text } })),
						duration,
						allow_multiselect: multiselect,
						layout_type: PollLayoutType.Default,
					});
					expect(new PollBuilder(json).toJSON()).toEqual(json);
				},
			),
			FC_RUNS(100),
		);

		await fc.assert(
			fc.property(
				nonEmptyTextArb,
				nonEmptyTextArb,
				fc.array(fc.record({ name: nonEmptyTextArb, value: nonEmptyTextArb, inline: fc.boolean() }), {
					maxLength: 6,
				}),
				(title, description, fields) => {
					const input = { title: 'orig', fields: [{ name: 'f0', value: 'v0', inline: false }] };
					const snapshot = structuredClone(input);

					const embed = new Embed(input).setTitle(title).setDescription(description).setFields(fields);
					expect(input).toEqual(snapshot);

					const json = embed.toJSON();
					expect(json).toEqual({ title, description, fields });
					expect(new Embed(json).toJSON()).toEqual(json);
				},
			),
			FC_RUNS(100),
		);
	});

	test('ApiHandler.routefy preserves major parameters, masks minor IDs, and masks webhook tokens', async () => {
		const handler = new ApiHandler({ token: 'test-token' });
		const tokenArb = fc.string({ minLength: 8, maxLength: 32 }).filter(s => /^[A-Za-z0-9_-]+$/.test(s));

		await fc.assert(
			fc.property(
				snowflakeArb,
				snowflakeArb,
				snowflakeArb,
				snowflakeArb,
				tokenArb,
				(majorA, majorB, minorA, minorB, webhookToken) => {
					const r1 = handler.routefy(`/channels/${majorA}/messages/${minorA}`, 'GET');
					const r2 = handler.routefy(`/channels/${majorA}/messages/${minorB}`, 'GET');
					expect(r1).toBe(`/channels/${majorA}/messages/:id`);
					expect(r1).toBe(r2);

					if (majorA !== majorB) {
						expect(handler.routefy(`/channels/${majorB}/messages/${minorA}`, 'GET')).not.toBe(r1);
					}

					expect(handler.routefy(`/guilds/${majorA}/members/${minorA}`, 'PATCH')).toBe(`/guilds/${majorA}/members/:id`);
					expect(handler.routefy(`/webhooks/${majorA}/${webhookToken}/messages/${minorA}`, 'PATCH')).toBe(
						`/webhooks/${majorA}/:token/messages/:id`,
					);
				},
			),
			FC_RUNS(100),
		);
	});

	test('calculateShardId maps arbitrary snowflakes deterministically into [0, totalShards)', async () => {
		await fc.assert(
			fc.property(snowflakeArb, fc.integer({ min: 1, max: 512 }), (guildId, totalShards) => {
				const shard = calculateShardId(guildId, totalShards);
				expect(Number.isInteger(shard)).toBe(true);
				expect(shard).toBeGreaterThanOrEqual(0);
				expect(shard).toBeLessThan(totalShards);
				expect(shard).toBe(Number((BigInt(guildId) >> 22n) % BigInt(totalShards)));
			}),
			FC_RUNS(150),
		);
	});
});
