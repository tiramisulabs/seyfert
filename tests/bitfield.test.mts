import { assert, describe, expect, test } from 'vitest';
import { BitField } from '../src/structures/extra/BitField';
import { PermissionsBitField } from '../src/structures/extra/Permissions';
import { PermissionFlagsBits } from '../src/types';

describe('PermissionsBitField', () => {
	test('rejects unknown permission names at compile time', () => {
		const p = new PermissionsBitField(['Administrator', '8', 8n]);

		expect(p.has('Administrator')).toBe(true);
		// @ts-expect-error a misspelled flag name must not widen to an arbitrary string
		expect(() => p.has('Administratorr')).toThrow(TypeError);
		// @ts-expect-error every array entry must be a known flag name or a numeric value
		expect(() => p.has(['BanMembers', 'Nope'])).toThrow(TypeError);
		// @ts-expect-error the constructor accepts the same resolvable values as has()
		expect(() => new PermissionsBitField('NotAPermission')).toThrow(TypeError);
	});

	test('resolve throws on invalid string', () => {
		const p = new PermissionsBitField();
		expect(() => p.resolve('not_a_flag' as any)).toThrow(TypeError);
	});

	test('resolve throws on NaN', () => {
		const p = new PermissionsBitField();
		expect(() => p.resolve(NaN as any)).toThrow(TypeError);
	});

	test('resolve throws on Infinity', () => {
		const p = new PermissionsBitField();
		expect(() => p.resolve(Infinity as any)).toThrow(TypeError);
	});

	test('resolve throws on float number', () => {
		const p = new PermissionsBitField();
		expect(() => p.resolve(1.5 as any)).toThrow(TypeError);
	});

	test('resolve throws on empty string', () => {
		const p = new PermissionsBitField();
		expect(() => p.resolve('' as any)).toThrow(TypeError);
	});

	test('has accepts scalar and array permissions', () => {
		const p = new PermissionsBitField(['CreateEvents', 'SendMessages']);

		assert.equal(p.has('CreateEvents'), true);
		assert.equal(p.has('Connect'), false);
		assert.equal(p.has(['CreateEvents', 'SendMessages']), true);
		assert.equal(p.has(['CreateEvents', 'Connect']), false);
	});

	test('strictHas accepts scalar and array permissions', () => {
		const p = new PermissionsBitField(['CreateEvents', 'SendMessages']);

		assert.equal(p.strictHas('CreateEvents'), true);
		assert.equal(p.strictHas('Connect'), false);
		assert.equal(p.strictHas(['CreateEvents', 'SendMessages']), true);
		assert.equal(p.strictHas(['CreateEvents', 'Connect']), false);
	});

	test('fast-path construction preserves Flags ownership, zero handling, and validation', () => {
		const zeroFromStr = new PermissionsBitField('0');
		const zeroFromBigInt = new PermissionsBitField(0n);
		const send = new PermissionsBitField(PermissionFlagsBits.SendMessages);
		const admin = new PermissionsBitField(PermissionFlagsBits.Administrator);

		expect(zeroFromStr.bits).toBe(0n);
		expect(zeroFromBigInt.bits).toBe(0n);
		expect(send.bits).toBe(PermissionFlagsBits.SendMessages);
		expect(send.Flags).toBe(PermissionFlagsBits);
		expect(Object.keys(send)).toEqual(['Flags', 'bit']);

		expect(() => new PermissionsBitField(-1n)).toThrow(TypeError);
		expect(() => new BitField(-1n)).toThrow(TypeError);
		expect(admin.has('SendMessages')).toBe(true);
		expect(() => admin.has('NotAPermission' as never)).toThrow(TypeError);

		const plainA = new BitField();
		const plainB = new BitField();
		plainA.Flags.Custom = 1n;
		expect(plainB.Flags.Custom).toBeUndefined();
	});
});
