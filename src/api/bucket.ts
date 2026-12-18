export class Bucket {
	remaining: number;
	reset = 0;
	resetAfter = 0;
	queue: {
		next: (cb: () => void, resolve: (data: any) => void, reject: (err: unknown) => void) => any;
		resolve: (data: any) => void;
		reject: (err: unknown) => void;
		/** Set when the caller aborts while the entry is queued; the entry is skipped without spending `remaining`. */
		cancelled?: boolean;
	}[] = [];
	processing?: NodeJS.Timeout | boolean;
	processingResetAfter?: NodeJS.Timeout | boolean;
	last?: number;
	constructor(public limit: number) {
		this.remaining = this.limit;
	}

	process(override = false) {
		this.dropCancelled();
		if (!this.queue.length) {
			// `true` marks an in-flight request; only its own next() may release that slot.
			if (this.processing && this.processing !== true) {
				clearTimeout(this.processing);
				this.processing = false;
			}
			return;
		}
		if (this.processing && !override) {
			return;
		}
		const now = Date.now();
		if (!this.reset || this.reset < now) {
			this.reset = now;
			this.remaining = this.limit;
		}
		this.last = now;
		if (this.remaining <= 0) {
			this.processing = setTimeout(
				() => {
					this.processing = false;
					this.process(true);
				},
				Math.max(0, (this.reset || 0) - now) + 1,
			);
			return;
		}
		--this.remaining;
		this.processing = true;

		const shift = this.queue.shift()!;
		shift.next(
			() => {
				// Drop cancelled entries here too: process(true) on a queue that drains to empty would keep the
				// in-flight marker and wedge every later push().
				this.dropCancelled();
				if (this.queue.length > 0) {
					this.process(true);
				} else {
					this.processing = false;
				}
			},
			shift.resolve,
			shift.reject,
		);
	}

	private dropCancelled() {
		while (this.queue[0]?.cancelled) this.queue.shift();
	}

	push(func: this['queue'][number], unshift?: boolean) {
		if (unshift) {
			this.queue.unshift(func);
		} else {
			this.queue.push(func);
		}
		this.process();
	}

	triggerResetAfter() {
		if (this.processingResetAfter || !this.resetAfter) return;

		this.processingResetAfter = setTimeout(() => {
			this.remaining++;
			this.processingResetAfter = undefined;
			const resetTimer = this.processing;
			if (!this.queue.length || !resetTimer || resetTimer === true) return;
			clearTimeout(resetTimer);
			this.processing = false;
			this.process(true);
		}, this.resetAfter * 1.5);
	}
}
