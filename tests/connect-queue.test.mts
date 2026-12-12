import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConnectQueue } from '../src/websocket/structures/timeout';

describe('ConnectQueue', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	test('applies concurrency changes without forgetting consumed capacity', async () => {
		vi.useFakeTimers();
		const queue = new ConnectQueue(100, 1);
		const callbacks: string[] = [];
		queue.push(() => callbacks.push('first'));
		queue.push(() => callbacks.push('second'));

		queue.concurrency = 2;
		expect(callbacks).toEqual(['first', 'second']);

		queue.concurrency = 1;
		queue.push(() => callbacks.push('third'));
		expect(callbacks).toEqual(['first', 'second']);

		queue.concurrency = 2;
		expect(callbacks).toEqual(['first', 'second']);

		await vi.advanceTimersByTimeAsync(100);
		expect(callbacks).toEqual(['first', 'second', 'third']);
	});

	test('grants one Identify per max_concurrency bucket per interval', async () => {
		vi.useFakeTimers();
		const queue = new ConnectQueue(5.5e3, 4);
		const granted: number[] = [];
		for (let shardId = 0; shardId < 8; shardId++) queue.push(() => granted.push(shardId), shardId);

		expect(granted).toEqual([0, 1, 2, 3]);
		// Shard 4 shares bucket 0 with shard 0 and must not identify inside that bucket's window.
		await vi.advanceTimersByTimeAsync(5.5e3 - 1);
		expect(granted).toEqual([0, 1, 2, 3]);

		await vi.advanceTimersByTimeAsync(1);
		expect(granted).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
	});

	test('runs every callback granted together even when one throws', async () => {
		vi.useFakeTimers();
		const queue = new ConnectQueue(5.5e3, 2);
		const granted: number[] = [];
		queue.push(() => granted.push(0), 0);
		queue.push(() => granted.push(1), 1);
		queue.push(() => {
			throw new Error('presence failed');
		}, 2);
		queue.push(() => granted.push(3), 3);

		// Shards 2 and 3 are granted in the same pass; the throw still surfaces, after shard 3 has run.
		await expect(vi.advanceTimersByTimeAsync(5.5e3)).rejects.toThrow('presence failed');
		expect(granted).toEqual([0, 1, 3]);
	});

	test('keys late and out-of-order Identify requests by shard bucket', async () => {
		vi.useFakeTimers();
		const queue = new ConnectQueue(5.5e3, 2);
		const granted: [shardId: number, at: number][] = [];
		const push = (shardId: number) => queue.push(() => granted.push([shardId, Date.now()]), shardId);
		const start = Date.now();
		for (const shardId of [0, 1, 2]) push(shardId);

		// Shard 0 loses its session after shard 2 took bucket 0 at 5.5s, so it waits for that window.
		await vi.advanceTimersByTimeAsync(7e3);
		push(0);
		// Shards 1 and 3 share bucket 1 and are pushed together.
		await vi.advanceTimersByTimeAsync(13e3);
		push(1);
		push(3);
		await vi.advanceTimersByTimeAsync(10e3);

		expect(granted.map(([shardId, at]) => [shardId, at - start])).toEqual([
			[0, 0],
			[1, 0],
			[2, 5.5e3],
			[0, 11e3],
			[1, 20e3],
			[3, 25.5e3],
		]);
	});

	test('keeps timer progress across alternating concurrency changes', async () => {
		vi.useFakeTimers();
		const queue = new ConnectQueue(100, 1);
		const callbacks: string[] = [];
		queue.push(() => callbacks.push('first'));
		queue.push(() => callbacks.push('second'));
		queue.push(() => callbacks.push('third'));

		await vi.advanceTimersByTimeAsync(20);
		queue.concurrency = 2;
		await vi.advanceTimersByTimeAsync(20);
		queue.concurrency = 1;
		await vi.advanceTimersByTimeAsync(20);
		queue.concurrency = 2;
		await vi.advanceTimersByTimeAsync(20);
		queue.concurrency = 1;
		await vi.advanceTimersByTimeAsync(20);

		expect(callbacks).toEqual(['first', 'second', 'third']);
	});
});
