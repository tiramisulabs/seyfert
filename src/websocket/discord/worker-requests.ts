import { randomUUID, type UUID } from 'node:crypto';
import { SeyfertError } from '../../common/it/error';
import type { Awaitable } from '../../common/types/util';
import { WORKER_TIMEOUT_MS } from './worker';

/** Requests waiting for a worker message carrying their nonce. */
export type PendingWorkerRequests = Map<string, { resolve: (value: any) => void; timeout: NodeJS.Timeout }>;

export function createRequestNonce(pending: PendingWorkerRequests): UUID {
	const uuid = randomUUID();
	if (pending.has(uuid)) return createRequestNonce(pending);
	return uuid;
}

function waitForResponse<T>(
	pending: PendingWorkerRequests,
	nonce: string,
	operation: string,
	timeoutMs = WORKER_TIMEOUT_MS,
): Promise<T> {
	return new Promise<T>((res, rej) => {
		const timeout = setTimeout(() => {
			pending.delete(nonce);
			rej(
				new SeyfertError('WORKER_TIMEOUT', {
					metadata: { nonce, operation, detail: `${operation} timed out (nonce: ${nonce}).` },
				}),
			);
		}, timeoutMs);
		pending.set(nonce, { resolve: res, timeout });
	});
}

/**
 * Registers `nonce` as pending, runs `send`, and resolves with the matching response. A failed send, a timeout,
 * or `interrupted` rejecting releases the pending entry.
 */
export async function sendWorkerRequest<T>(
	pending: PendingWorkerRequests,
	nonce: string,
	operation: string,
	send: () => Awaitable<unknown>,
	timeoutMs?: number,
	interrupted?: Promise<never>,
): Promise<T> {
	const response = waitForResponse<T>(pending, nonce, operation, timeoutMs);
	try {
		const request = Promise.all([response, send()]);
		const [result] = await (interrupted ? Promise.race([request, interrupted]) : request);
		return result;
	} catch (error) {
		const entry = pending.get(nonce);
		if (entry) {
			pending.delete(nonce);
			clearTimeout(entry.timeout);
		}
		throw error;
	}
}

/** Resolves the request waiting on `nonce`. Responses for unknown or expired nonces are ignored. */
export function resolveWorkerRequest(pending: PendingWorkerRequests, nonce: string, value: unknown) {
	const entry = pending.get(nonce);
	if (!entry) return;
	pending.delete(nonce);
	clearTimeout(entry.timeout);
	entry.resolve(value);
}
