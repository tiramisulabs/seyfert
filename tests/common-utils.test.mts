import { describe, expect, test } from 'vitest';
import { resolveColor, resolvePartialEmoji } from '../lib/common/it/utils';

describe('common utils', () => {
	test('resolveColor validates hex, numeric, and rgb bounds', () => {
		expect(() => resolveColor('#zzzzzz')).toThrow();
		expect(() => resolveColor('#1000000')).toThrow();
		expect(() => resolveColor(-1)).toThrow();
		expect(() => resolveColor(0xffffff + 1)).toThrow();
		expect(() => resolveColor([300, 0, 0])).toThrow();
		expect(() => resolveColor([0, -1, 0])).toThrow();

		expect(resolveColor('#FFFFFF')).toBe(0xffffff);
		expect(resolveColor('#0')).toBe(0);
		expect(resolveColor('#abc')).toBe(0xabc);
		expect(resolveColor('#0000001')).toBe(1);
		expect(resolveColor(0xffffff)).toBe(0xffffff);
		expect(resolveColor([255, 255, 255])).toBe(0xffffff);
	});

	test('resolvePartialEmoji avoids double-encoding and resolves object forms', () => {
		expect(resolvePartialEmoji('%F0%9F%91%8D')).toEqual({ name: '👍', id: null });
		expect(resolvePartialEmoji('👍')).toEqual({ name: '👍', id: null });
		expect(resolvePartialEmoji({ name: '👍' })).toEqual({ name: '👍', id: null });
		expect(resolvePartialEmoji({ name: 'seyfert', id: '123456789012345678' })).toEqual({
			name: 'seyfert',
			id: '123456789012345678',
			animated: false,
		});
		expect(resolvePartialEmoji({ id: '123456789012345678' })).toBeUndefined();
	});
});
