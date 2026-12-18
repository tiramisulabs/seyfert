/**
 * Base error type used by Seyfert.
 *
 * It supports optional machine-readable metadata and preserves the original
 * cause when wrapping lower-level errors.
 * A non-empty `metadata.detail` becomes the message captured at construction
 * when it adds information beyond the catalog message.
 *
 * @remarks
 * For validation errors, prefer structured metadata (you can use
 * {@link createValidationMetadata}) with:
 * - `expected`: expected value or shape
 * - `received`: received value
 * - `receivedType`: optional primitive/runtime type
 *
 * @example
 * ```ts
 * throw new SeyfertError('INVALID_TOKEN', {
 *   metadata: { shardId: 0 },
 * });
 * ```
 */
export class SeyfertError extends Error {
	/**
	 * Error name used in logs and stack traces.
	 */
	override name = 'SeyfertError';

	/**
	 * Optional machine-readable error identifier.
	 */
	code: SeyfertErrorCode;

	/**
	 * Optional contextual data attached to the error.
	 */
	metadata?: Record<string, unknown>;

	static is(error: unknown): error is SeyfertError;
	static is<C extends SeyfertErrorCode>(error: unknown, code: C): error is SeyfertError & { code: C };
	static is<C extends SeyfertErrorCode>(error: unknown, code?: C): error is SeyfertError & { code: C } {
		return error instanceof SeyfertError && (code === undefined || error.code === code);
	}

	/**
	 * Creates a SeyfertError instance.
	 *
	 * @param code Machine-readable error code.
	 * @param options Additional error options.
	 * @param options.metadata Optional contextual metadata for diagnostics.
	 * @param options.cause Original error that caused this error.
	 */
	constructor(code: SeyfertErrorCode, options?: { metadata?: Record<string, unknown>; cause?: unknown }) {
		super(resolveSeyfertErrorMessage(code, options?.metadata), { cause: options?.cause });
		this.code = code;
		this.metadata = options?.metadata;
		Error.captureStackTrace?.(this, SeyfertError);
	}

	/**
	 * Serializes the error into a plain object.
	 *
	 * @returns Serializable error payload including name, message, code, metadata and cause.
	 */
	toJSON() {
		return {
			name: this.name,
			message: this.message,
			code: this.code,
			metadata: this.metadata,
			cause: this.cause,
		};
	}
}

export function createValidationMetadata(expected: unknown, received: unknown, metadata: Record<string, unknown> = {}) {
	const receivedType = received === null ? 'null' : Array.isArray(received) ? 'array' : typeof received;
	return {
		...metadata,
		expected,
		received,
		receivedType,
	};
}

export const SeyfertErrorMessages = {
	INTERNAL_ERROR: 'Internal error.',
	INVALID_TOKEN: 'Invalid token.',
	FUNCTION_NOT_IMPLEMENTED: 'Function not implemented.',
	NO_SEYFERT_CONFIG: 'No seyfert.config file found.',
	SEYFERT_CONFIG_LOAD_ERROR: 'Failed to load seyfert.config file.',
	BAD_OPTION: 'Bad option.',
	INVALID_EMOJI: 'Invalid emoji.',
	EMOJI_NOT_RESOLVABLE: 'Emoji not resolvable.',
	INVALID_OPTIONS_LENGTH: 'Invalid options length.',
	MISSING_COMPONENT: 'Cannot convert to JSON without a component.',
	MISSING_ACCESSORY: 'Cannot convert to JSON without an accessory.',
	MISSING_MEDIA: 'Cannot convert to JSON without media.',
	MISSING_MODAL_CUSTOM_ID: 'Cannot convert to JSON without a custom_id.',
	MISSING_MODAL_TITLE: 'Cannot convert to JSON without a title.',
	MISSING_POLL_QUESTION: 'Cannot convert to JSON without a question.',
	MISSING_POLL_ANSWERS: 'Cannot convert to JSON without answers.',
	MISSING_RADIO_GROUP_OPTION_LABEL: 'Cannot convert to JSON without a label.',
	MISSING_RADIO_GROUP_OPTION_VALUE: 'Cannot convert to JSON without a value.',
	MISSING_STRING_SELECT_OPTION_LABEL: 'Cannot convert to JSON without a label.',
	MISSING_STRING_SELECT_OPTION_VALUE: 'Cannot convert to JSON without a value.',
	INVALID_ATTACHMENT_TYPE: 'Invalid attachment type.',
	INVALID_ANSWER_ID: 'Invalid answer id.',
	INVALID_AUDIT_LOG_LIMIT: 'Invalid audit log limit.',
	INVALID_DATE: 'Invalid date.',
	CONFLICTING_AUDIT_LOG_CURSOR: 'Conflicting audit log cursor.',
	MISSING_INCIDENT_ACTIONS: 'Missing incident actions.',
	INVALID_STAGE_INSTANCE_TOPIC: 'Invalid stage instance topic.',
	MISSING_SUBSCRIPTION_SKU: 'Missing subscription SKU.',
	UNKNOWN_SKU: 'Unknown SKU.',
	INVALID_SKU_SUBSCRIPTION_LIMIT: 'Invalid SKU subscription limit.',
	UNDEFINED_LOCALE: 'Undefined locale.',
	INTERACTION_ALREADY_REPLIED: 'Interaction already replied.',
	CANNOT_USE_REPLY: 'Cannot use reply in this interaction.',
	CANNOT_USE_MODAL: 'Cannot use modal without an interaction.',
	RELOAD_NOT_SUPPORTED: 'Reload in Cloudflare worker is not supported.',
	RELOAD_EMPTY: 'The reloaded file exported nothing the handler could load.',
	RELOAD_FAILED: 'Some files could not be reloaded.',
	API_WORKER_PROXY_PARENT_REQUIRED: 'Cannot use workerProxy without a parent.',
	WORKER_TIMEOUT: 'Worker request timed out.',
	WORKER_THREADS_REQUIRED: 'worker_threads is required for this operation.',
	PLUGIN_FAILED: 'Plugin failed.',
	PLUGIN_TEARDOWN_FAILED: 'Plugin teardown failed.',
	WORKER_AND_SHARD_ID_REQUIRED: 'workerId and shardId are required.',
	WORKER_NOT_FOUND: 'Worker not found.',
	INVALID_SHARD_ID: 'Invalid shardId.',
	INVALID_WORKER_REQUEST: 'Invalid request from unavailable worker.',
	CANNOT_OVERRIDE_EXISTING_SHARD: 'Cannot override existing shard.',
	HOT_RELOAD_IN_PROGRESS: 'A worker hot reload is already in progress.',
	HOT_RELOAD_UNSUPPORTED: 'Worker hot reload is not supported in this state.',
	INVALID_SEC_WEBSOCKET_ACCEPT_HEADER: 'Invalid sec-websocket-accept header.',
	REQUEST_GUILD_MEMBERS_TIMEOUT: 'Request guild members timed out, 30s without receiving a chunk.',
	CACHE_TIMEOUT: 'Cache request timed out.',
	CACHE_USERS_DISABLED: 'Users cache is disabled.',
	CACHE_MEMBERS_DISABLED: 'Members cache is disabled.',
	CACHE_CHANNELS_DISABLED: 'Channels cache is disabled.',
	CACHE_OVERWRITES_DISABLED: 'Overwrites cache is disabled.',
	CACHE_USERS_VALUES_SIZE_MISMATCH: 'Users values size does not match expected size.',
	CACHE_USERS_COUNT_MISMATCH: 'Users count does not match expected amount.',
	CACHE_USERS_COUNT_NOT_ZERO: 'Users count should be zero.',
	CACHE_MEMBERS_GUILD_VALUES_SIZE_MISMATCH: 'Guild members values size does not match expected size.',
	CACHE_MEMBERS_GUILD_COUNT_MISMATCH: 'Guild members count does not match expected amount.',
	CACHE_MEMBERS_VALUES_SIZE_MISMATCH: 'Members values size does not match expected size.',
	CACHE_MEMBERS_GLOBAL_COUNT_MISMATCH: 'Global members count does not match expected amount.',
	CACHE_MEMBERS_COUNT_NOT_ZERO: 'Members count should be zero.',
	CACHE_CHANNELS_GUILD_VALUES_SIZE_MISMATCH: 'Guild channels values size does not match expected size.',
	CACHE_CHANNELS_GUILD_COUNT_MISMATCH: 'Guild channels count does not match expected amount.',
	CACHE_CHANNELS_VALUES_SIZE_MISMATCH: 'Channels values size does not match expected size.',
	CACHE_CHANNELS_COUNT_MISMATCH: 'Channels count does not match expected amount.',
	CACHE_CHANNELS_COUNT_NOT_ZERO: 'Channels count should be zero.',
	CACHE_OVERWRITES_CHANNEL_VALUES_SIZE_MISMATCH: 'Channel overwrites values size does not match expected size.',
	CACHE_OVERWRITES_CHANNEL_COUNT_MISMATCH: 'Channel overwrites count does not match expected amount.',
	CACHE_OVERWRITE_NOT_FOUND: 'Overwrite cache entry was not found.',
	CACHE_OVERWRITES_COUNT_NOT_ZERO: 'Overwrites count should be zero.',
	INVALID_RETRY_AFTER: 'Could not extract retry_after from 429 response.',
	API_REQUEST_TIMEOUT: 'REST request timed out.',
	GUILD_SEARCH_INDEX_NOT_READY: 'Guild search index is not yet available.',
};

export type SeyfertErrorCode = keyof typeof SeyfertErrorMessages | (string & {});

function resolveSeyfertErrorMessage(code: SeyfertErrorCode, metadata?: Record<string, unknown>) {
	const catalogMessage = Object.hasOwn(SeyfertErrorMessages, code)
		? SeyfertErrorMessages[code as keyof typeof SeyfertErrorMessages]
		: undefined;
	const detail = typeof metadata?.detail === 'string' ? metadata.detail.trim() : '';

	if (!detail) return catalogMessage ?? titleizeErrorCode(code);
	if (!catalogMessage) return detail;
	return normalizeErrorMessage(detail) === normalizeErrorMessage(catalogMessage) ? catalogMessage : detail;
}

function normalizeErrorMessage(message: string) {
	return message.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();
}

function titleizeErrorCode(code: string) {
	return code
		.toLowerCase()
		.split('_')
		.filter(Boolean)
		.map(word => word[0]!.toUpperCase() + word.slice(1))
		.join(' ');
}
