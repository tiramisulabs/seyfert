export class ConnectTimeout {
	readonly promises: ((x: boolean) => any)[] = [];
	protected interval?: NodeJS.Timeout = undefined;
	constructor(public intervalTime = 5000) {}

	wait() {
		return new Promise<boolean>(res => {
			if (!this.promises.length) {
				this.interval = setInterval(() => {
					this.shift();
				}, this.intervalTime);
				res(true);
			}
			this.promises.push(res);
		});
	}

	shift() {
		this.promises.shift()?.(true);
		if (!this.promises.length) {
			clearInterval(this.interval);
			this.interval = undefined;
		}
	}
}

/**
 * Grants Identify slots per rate-limit bucket. Discord keys Identify by `shard_id % max_concurrency` and allows one
 * Identify per bucket per window, so each bucket waits `intervalTime` after its last grant. A callback pushed without
 * a shard id takes whichever bucket frees first.
 */
export class ConnectQueue {
	private queue: { callback: () => unknown; shardId?: number }[] = [];
	/** When each bucket may grant again; kept across concurrency changes so consumed windows are not forgotten. */
	private readonly bucketReadyAt = new Map<number, number>();
	private _concurrency: number;
	protected interval?: NodeJS.Timeout = undefined;

	constructor(
		public intervalTime = 5000,
		concurrency = 1,
	) {
		this._concurrency = concurrency;
	}

	get concurrency() {
		return this._concurrency;
	}

	set concurrency(concurrency: number) {
		if (concurrency === this._concurrency) return;
		this._concurrency = concurrency;
		this.drain();
	}

	push(callback: () => unknown, shardId?: number) {
		let granted = false;
		let result: unknown;
		this.queue.push({
			callback: () => {
				granted = true;
				result = callback();
			},
			shardId,
		});
		// Earlier entries go first, so a free bucket cannot be taken from a callback that is already waiting for it.
		this.drain();
		return granted ? result : this.queue.length;
	}

	/** Waits for the earliest bucket that a queued callback can use. */
	startInterval() {
		clearTimeout(this.interval);
		this.interval = undefined;
		if (!this.queue.length) return;
		let next = Number.POSITIVE_INFINITY;
		for (const { shardId } of this.queue) next = Math.min(next, this.nextGrantAt(shardId));
		this.interval = setTimeout(
			() => {
				this.interval = undefined;
				this.drain();
			},
			Math.max(0, next - Date.now()),
		);
	}

	private drain() {
		const now = Date.now();
		const granted: (() => unknown)[] = [];
		this.queue = this.queue.filter(({ callback, shardId }) => {
			const bucket = this.freeBucket(shardId, now);
			if (bucket === undefined) return true;
			this.bucketReadyAt.set(bucket, now + this.intervalTime);
			granted.push(callback);
			return false;
		});
		// Schedule the remaining entries before running callbacks, so a throwing or reentrant one cannot stall them.
		this.startInterval();
		// Every granted callback runs even if an earlier one throws; the first error is rethrown afterwards.
		let failed = false;
		let failure: unknown;
		for (const callback of granted) {
			try {
				callback();
			} catch (error) {
				if (failed) continue;
				failed = true;
				failure = error;
			}
		}
		if (failed) throw failure;
	}

	private freeBucket(shardId: number | undefined, now: number) {
		if (shardId !== undefined) {
			const bucket = shardId % this._concurrency;
			return (this.bucketReadyAt.get(bucket) ?? 0) <= now ? bucket : undefined;
		}
		for (let bucket = 0; bucket < this._concurrency; bucket++)
			if ((this.bucketReadyAt.get(bucket) ?? 0) <= now) return bucket;
		return undefined;
	}

	private nextGrantAt(shardId: number | undefined) {
		if (shardId !== undefined) return this.bucketReadyAt.get(shardId % this._concurrency) ?? 0;
		let next = Number.POSITIVE_INFINITY;
		for (let bucket = 0; bucket < this._concurrency; bucket++)
			next = Math.min(next, this.bucketReadyAt.get(bucket) ?? 0);
		return next;
	}
}
