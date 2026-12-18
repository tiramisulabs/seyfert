import { assert, describe, expect, test, vi } from 'vitest';
import { Collection, LimitedCollection } from '../src/collection';

function withFakeTimers(run: () => void) {
	vi.useFakeTimers();
	try {
		run();
	} finally {
		vi.useRealTimers();
	}
}

describe('Collection', () => {
	test('filterCollection preserves keys in a new collection', () => {
		const collection = new Collection<string, { type: 'keep' | 'drop'; label: string }>([
			['one', { type: 'keep', label: 'first' }],
			['two', { type: 'drop', label: 'second' }],
			['three', { type: 'keep', label: 'third' }],
		]);

		const filtered = collection.filterCollection(value => value.type === 'keep');

		assert.instanceOf(filtered, Collection);
		assert.notEqual(filtered, collection);
		assert.deepEqual(
			[...filtered.entries()],
			[
				['one', { type: 'keep', label: 'first' }],
				['three', { type: 'keep', label: 'third' }],
			],
		);
	});

	test('reduce handles initial, inferred, and empty collections', () => {
		const c = new Collection<number, number>([
			[1, 10],
			[2, 20],
		]);
		assert.equal(
			c.reduce((acc, v) => acc + v, 5),
			35,
		);
		assert.equal(
			c.reduce((acc, v) => acc + v),
			30,
		);
		expect(() => new Collection<number, number>().reduce((acc, v) => acc + v)).toThrow(TypeError);
	});
});

describe('LimitedCollection', () => {
	test('set reports limit acceptance independently of reentrant deletion', () => {
		const retained = new LimitedCollection<number, string>();
		assert.equal(retained.set(1, 'one'), true);

		const fractionalLimit = new LimitedCollection<number, string>({ limit: 0.5 });
		assert.equal(fractionalLimit.set(1, 'one'), false);
		assert.equal(fractionalLimit.size, 0);

		let reentrant: LimitedCollection<number, string>;
		reentrant = new LimitedCollection({
			limit: 1,
			onDelete(key) {
				if (key === 1) reentrant.delete(2);
			},
		});
		reentrant.set(1, 'one');
		assert.equal(reentrant.set(2, 'two'), true);
		assert.equal(reentrant.has(2), false);
	});

	test('validates limits and expirations while ignoring non-expiring durations', () => {
		withFakeTimers(() => {
			assert.throws(() => new LimitedCollection({ limit: Number.NaN }), TypeError);
			assert.throws(() => new LimitedCollection({ expire: Number.NaN }), TypeError);
			assert.throws(() => new LimitedCollection({ expire: 2_147_483_648 }), RangeError);
			assert.doesNotThrow(() => new LimitedCollection({ expire: 2_147_483_647 }));

			const disabled = new LimitedCollection<string, number>({ limit: 0 });
			assert.doesNotThrow(() => disabled.set('ignored', 1, Number.NaN));
			assert.equal(disabled.size, 0);

			const negativeLimit = new LimitedCollection<string, number>({ limit: -1 });
			negativeLimit.set('one', 1);
			assert.equal(negativeLimit.size, 0);

			const infiniteLimit = new LimitedCollection<string, number>({ limit: Number.POSITIVE_INFINITY });
			infiniteLimit.set('one', 1);
			assert.equal(infiniteLimit.size, 1);

			const nonExpiring = new LimitedCollection<string, number>({ expire: Number.POSITIVE_INFINITY });
			assert.throws(() => nonExpiring.set('invalid', 1, Number.NaN), TypeError);
			assert.throws(() => nonExpiring.set('invalid', 1, 2_147_483_648), RangeError);
			nonExpiring.set('default', 1);
			nonExpiring.set('zero', 2, 0);
			nonExpiring.set('negative', 3, -1);
			nonExpiring.set('negative-inf', 4, Number.NEGATIVE_INFINITY);
			nonExpiring.set('positive-inf', 5, Number.POSITIVE_INFINITY);
			assert.equal(nonExpiring.size, 5);
			for (const key of ['default', 'zero', 'negative', 'negative-inf', 'positive-inf']) {
				assert.equal(nonExpiring.raw(key)?.expire, -1);
				assert.equal(nonExpiring.raw(key)?.expireOn, -1);
			}
			assert.equal(nonExpiring.closer, undefined);
			assert.equal(vi.getTimerCount(), 0);
		});
	});

	test('cancels expiration timers when replacing the closer by key equality or deleting reentrantly', () => {
		withFakeTimers(() => {
			const onDelete = vi.fn();
			const key = Number.NaN;
			const collection = new LimitedCollection<number, number>({ onDelete });
			collection.set(key, 1, 100);
			assert.equal(vi.getTimerCount(), 1);

			collection.set(key, 2, Number.POSITIVE_INFINITY);
			assert.equal(vi.getTimerCount(), 0);

			vi.advanceTimersByTime(101);
			assert.equal(collection.get(key), 2);
			assert.equal(onDelete.mock.calls.length, 0);

			const reentrant = new LimitedCollection<string, string>({
				onDelete: (k, value) => reentrant.set(k, value, 5),
			});
			reentrant.set('entry', 'value');
			reentrant.delete('entry');
			assert.equal(reentrant.size, 0);
			assert.equal(vi.getTimerCount(), 0);
		});
	});

	test('resetOnDemand extends expiry on get', () => {
		withFakeTimers(() => {
			const c = new LimitedCollection<number, string>({ resetOnDemand: true });
			c.set(1, 'one', 100);
			vi.advanceTimersByTime(80);
			c.get(1); // should reset the expiry
			vi.advanceTimersByTime(80);
			assert.equal(c.has(1), true);
			vi.advanceTimersByTime(21);
			assert.equal(c.has(1), false);
		});
	});

	test('clears timers on clear and keeps one tracked timer across reentrant expiration replacement', () => {
		withFakeTimers(() => {
			const plain = new LimitedCollection<number, string>({ expire: 100 });
			plain.set(1, 'one');
			assert.equal(vi.getTimerCount(), 1);
			plain.clear();
			assert.equal(vi.getTimerCount(), 0);
			vi.advanceTimersByTime(200);
			assert.equal(plain.size, 0);

			const c = new LimitedCollection<number, string>({
				expire: 100,
				onDelete: key => {
					if (key !== 1) return;
					c.clear();
					c.set(2, 'two');
				},
			});
			c.set(1, 'one');

			vi.advanceTimersByTime(100);
			assert.equal(c.has(2), true);
			assert.equal(vi.getTimerCount(), 1);

			c.clear();
			assert.equal(vi.getTimerCount(), 0);
		});
	});

	test('expires large batches in chunks and cancels pending continuation on clear', () => {
		withFakeTimers(() => {
			const drainFirstBatch = (size: number) => {
				const deleted: number[] = [];
				const c = new LimitedCollection<number, string>({ onDelete: key => deleted.push(key) });
				for (let key = 0; key < size; key++) c.set(key, String(key), 100);
				vi.advanceTimersByTime(100);
				assert.ok(c.size > 0 && c.size < size);
				assert.equal(deleted.length, size - c.size);
				const firstBatchSize = deleted.length;
				vi.runAllTimers();
				assert.equal(c.size, 0);
				assert.equal(deleted.length, size);
				assert.equal(new Set(deleted).size, size);
				return firstBatchSize;
			};

			assert.equal(drainFirstBatch(1_500), drainFirstBatch(3_000));

			const deleted: number[] = [];
			const c = new LimitedCollection<number, string>({ onDelete: key => deleted.push(key) });
			for (let key = 0; key < 1_500; key++) c.set(key, String(key), 100);
			vi.advanceTimersByTime(100);
			const deletedBeforeClear = deleted.length;
			assert.equal(vi.getTimerCount(), 1);
			c.clear();
			assert.equal(vi.getTimerCount(), 0);
			vi.runAllTimers();
			assert.equal(deleted.length, deletedBeforeClear);
		});
	});

	test('preserves state and schedules when onDelete throws during eviction, delete, or expiration', () => {
		withFakeTimers(() => {
			const evicted = new LimitedCollection<number, string>({
				limit: 1,
				onDelete: key => {
					if (key === 1) throw new Error('rejected deletion');
				},
			});
			evicted.set(1, 'one', 60_000);
			expect(() => evicted.set(2, 'two', 100)).toThrow('rejected deletion');
			assert.equal(evicted.has(1), true);
			assert.equal(evicted.has(2), true);

			vi.advanceTimersByTime(100);
			assert.equal(evicted.has(2), false);
			assert.equal(evicted.has(1), true);
			assert.equal(vi.getTimerCount(), 1);
			evicted.clear();

			const deleted = new LimitedCollection<number, string>({
				onDelete: () => {
					throw new Error('rejected deletion');
				},
			});
			deleted.set(1, 'one', 100);
			expect(() => deleted.delete(1)).toThrow('rejected deletion');
			assert.equal(deleted.has(1), true);
			assert.equal(vi.getTimerCount(), 1);
			deleted.clear();

			const calls: number[] = [];
			const expiring = new LimitedCollection<number, string>({
				onDelete: key => {
					calls.push(key);
					if (key === 1) throw new Error('rejected deletion');
				},
			});
			expiring.set(1, 'one', 100);
			expiring.set(2, 'two', 200);

			expect(() => vi.advanceTimersByTime(100)).toThrow('rejected deletion');
			assert.deepEqual(calls, [1]);
			assert.equal(expiring.has(1), true);
			assert.equal(expiring.has(2), true);
			assert.equal(vi.getTimerCount(), 1);

			vi.advanceTimersByTime(100);
			assert.deepEqual(calls, [1, 2]);
			assert.equal(expiring.has(1), true);
			assert.equal(expiring.has(2), false);
			assert.equal(vi.getTimerCount(), 0);
		});
	});

	test('replacing the closer with a later expiry schedules the next closer without expiring early', () => {
		withFakeTimers(() => {
			const collection = new LimitedCollection<string, number>();
			collection.set('replaced', 1, 100);
			collection.set('next', 2, 200);
			vi.advanceTimersByTime(20);

			collection.set('replaced', 3, 300);
			assert.equal(vi.getTimerCount(), 1);

			vi.advanceTimersByTime(90);
			assert.equal(collection.get('replaced'), 3);
			assert.equal(collection.has('next'), true);

			vi.advanceTimersToNextTimer();
			assert.equal(collection.has('next'), false);
			assert.equal(collection.get('replaced'), 3);

			vi.advanceTimersByTime(121);
			assert.equal(collection.has('replaced'), false);
		});
	});

	test('iterates plain values and exposes raw metadata separately', () => {
		const collection = new LimitedCollection<string, number>();

		collection.set('one', 1);
		collection.set('two', 2);

		assert.deepEqual([...collection.values()], [1, 2]);
		assert.deepEqual(
			[...collection.entries()],
			[
				['one', 1],
				['two', 2],
			],
		);
		assert.deepEqual(
			[...collection],
			[
				['one', 1],
				['two', 2],
			],
		);
		assert.deepEqual(
			[...collection.rawValues()],
			[
				{ value: 1, expire: -1, expireOn: -1 },
				{ value: 2, expire: -1, expireOn: -1 },
			],
		);
		assert.deepEqual(
			[...collection.rawEntries()],
			[
				['one', { value: 1, expire: -1, expireOn: -1 }],
				['two', { value: 2, expire: -1, expireOn: -1 }],
			],
		);
	});
});
