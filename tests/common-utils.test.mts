import { mockId } from '@slipher/testing';
import { describe, expect, test, vi } from 'vitest';
import { Formatter } from '../lib/common/it/formatter';
import { resolveColor, resolvePartialEmoji, snowflakeToTimestamp } from '../lib/common/it/utils';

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

	test('Random covers the whole color range, white included', () => {
		const random = vi.spyOn(Math, 'random');
		try {
			random.mockReturnValue(0);
			expect(resolveColor('Random')).toBe(0);
			random.mockReturnValue(1 - Number.EPSILON);
			expect(resolveColor('Random')).toBe(0xffffff);
		} finally {
			random.mockRestore();
		}
	});

	test('snowflakeToTimestamp returns the unix millisecond timestamp as a number', () => {
		const timestamp = Date.UTC(2024, 0, 2, 3, 4, 5);

		expect(snowflakeToTimestamp(mockId({ at: timestamp }))).toBe(timestamp);
	});

	test('Formatter.timestamp formats Date and unix millisecond timestamps with the default relative style', () => {
		const timestampMs = Date.UTC(2024, 0, 2, 3, 4, 5, 678);
		const expected = `<t:${Math.floor(timestampMs / 1000)}:R>`;

		expect(Formatter.timestamp(new Date(timestampMs))).toBe(expected);
		expect(Formatter.timestamp(timestampMs)).toBe(expected);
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
