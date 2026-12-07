import { PermissionFlagsBits } from '../../types';
import { BitField, type BitFieldResolvable } from './BitField';

export class PermissionsBitField extends BitField<typeof PermissionFlagsBits> {
	/** @internal */
	static override DefaultFlags = PermissionFlagsBits;
	declare Flags: typeof PermissionFlagsBits;
	static All = Object.values(PermissionFlagsBits).reduce((acc, value) => acc | value, 0n);

	constructor(
		bitfields?: BitFieldResolvable<typeof PermissionFlagsBits> | BitFieldResolvable<typeof PermissionFlagsBits>[],
	) {
		super(typeof bitfields === 'bigint' ? bitfields : undefined);
		if (bitfields && typeof bitfields !== 'bigint' && bitfields !== '0') {
			this.bit = this.resolve(bitfields);
		}
	}

	has(bits: BitFieldResolvable<typeof PermissionFlagsBits> | BitFieldResolvable<typeof PermissionFlagsBits>[]) {
		const resolved = this.resolve(bits);
		const current = this.bits;
		return (
			(current & resolved) === resolved ||
			(current & PermissionFlagsBits.Administrator) === PermissionFlagsBits.Administrator
		);
	}

	strictHas(bits: BitFieldResolvable<typeof PermissionFlagsBits> | BitFieldResolvable<typeof PermissionFlagsBits>[]) {
		const resolved = this.resolve(bits);
		return (this.bits & resolved) === resolved;
	}

	static resolve<T extends typeof PermissionFlagsBits>(bits: BitFieldResolvable<T> | BitFieldResolvable<T>[]): bigint {
		return BitField.prototype.resolve(
			bits as BitFieldResolvable<typeof PermissionFlagsBits> | BitFieldResolvable<typeof PermissionFlagsBits>[],
			PermissionFlagsBits,
		);
	}

	toString() {
		return this.bit.toString();
	}
}
