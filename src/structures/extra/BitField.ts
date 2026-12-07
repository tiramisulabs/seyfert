export type BitFieldResolvable<T extends object> = keyof T | number | bigint | `${bigint}`;

function isDigits(value: string): boolean {
	const len = value.length;
	if (len === 0) return false;
	for (let i = 0; i < len; i++) {
		const code = value.charCodeAt(i);
		if (code < 48 || code > 57) return false;
	}
	return true;
}

function resolveSingleBit<T extends object>(bit: BitFieldResolvable<T>, flags: Record<string, bigint>): bigint {
	switch (typeof bit) {
		case 'string':
			if (Object.hasOwn(flags, bit)) {
				return flags[bit]!;
			}
			if (isDigits(bit)) {
				return BigInt(bit);
			}
			throw new TypeError(`Cannot resolve bitfield: ${bit}`);
		case 'number':
			if (!Number.isSafeInteger(bit) || bit < 0) {
				throw new TypeError(`Cannot resolve bitfield: ${bit}`);
			}
			return BigInt(bit);
		case 'bigint':
			if (bit < 0n) {
				throw new TypeError(`Cannot resolve bitfield: ${bit}`);
			}
			return bit;
		default:
			throw new TypeError(`Cannot resolve bitfield: ${typeof bit === 'symbol' ? String(bit) : (bit as unknown)}`);
	}
}

export class BitField<T extends object> {
	static None = 0n;
	/** @internal */
	static DefaultFlags?: Record<string, bigint>;
	Flags: Record<string, bigint>;

	protected bit: bigint;

	constructor(bitfields?: BitFieldResolvable<T>) {
		this.Flags = (new.target as typeof BitField).DefaultFlags ?? {};
		if (!bitfields) {
			this.bit = BitField.None;
		} else if (typeof bitfields === 'bigint') {
			if (bitfields < 0n) throw new TypeError(`Cannot resolve bitfield: ${bitfields}`);
			this.bit = bitfields;
		} else {
			this.bit = this.resolve(bitfields);
		}
	}

	set bits(bits: BitFieldResolvable<T>) {
		this.bit = this.resolve(bits);
	}

	get bits(): bigint {
		return this.bit;
	}

	has(bits: BitFieldResolvable<T> | BitFieldResolvable<T>[]) {
		const resolved = this.resolve(bits);
		return (this.bits & resolved) === resolved;
	}

	missings(bits: BitFieldResolvable<T>[]) {
		const current = this.bits;
		const missing: bigint[] = [];
		for (let i = 0; i < bits.length; i++) {
			const resolved = this.resolve(bits[i]!);
			if ((current & resolved) !== resolved) missing.push(resolved);
		}
		return missing;
	}

	equals(other: BitFieldResolvable<T>[]) {
		return this.bits === this.resolve(other);
	}

	keys(bits: BitFieldResolvable<T>[] = [this.bits]): (keyof T)[] {
		const bitsResolved = bits.map(bit => this.resolve(bit));
		return Object.entries(this.Flags).reduce(
			(acc, value) => {
				if (bitsResolved.some(bit => (bit & value[1]) === value[1])) {
					acc.push(value[0] as keyof T);
					return acc;
				}
				return acc;
			},
			[] as (keyof T)[],
		);
	}

	values(bits: BitFieldResolvable<T>[] = [this.bits]) {
		const bitsResolved = bits.map(bit => this.resolve(bit));
		return Object.entries(this.Flags).reduce((acc, value) => {
			if (bitsResolved.some(bit => (bit & value[1]) === value[1])) {
				acc.push(value[1]);
				return acc;
			}
			return acc;
		}, [] as bigint[]);
	}

	add(bits: BitFieldResolvable<T>[]) {
		for (const bit of bits) {
			if (!bit) continue;
			this.bits |= this.resolve(bit);
		}
		return this.bits;
	}

	remove(bits: BitFieldResolvable<T>[]): bigint {
		for (const bit of bits) {
			this.bits &= ~this.resolve(bit);
		}
		return this.bits;
	}

	resolve(bits: BitFieldResolvable<T> | BitFieldResolvable<T>[], _flags?: Record<string, bigint>): bigint {
		const flags = _flags ?? this.Flags;
		if (!Array.isArray(bits)) return resolveSingleBit(bits, flags);

		let bitsResult = 0n;
		for (let i = 0; i < bits.length; i++) {
			bitsResult |= resolveSingleBit(bits[i]!, flags);
		}
		return bitsResult;
	}
}
