import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { LangsHandler } from '../src/langs/handler';

function createHandler() {
	const warn = vi.fn();
	const handler = new LangsHandler({ warn } as never);
	return { handler, warn };
}

function moduleNamespace(exports: Record<string, unknown>) {
	return Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
}

describe('LangsHandler module loading', () => {
	test('set applies sync hooks immediately and awaits async hooks in input order', async () => {
		const { handler: syncHandler } = createHandler();
		const syncResult = syncHandler.set([{ name: 'en-US.json', file: { default: { greeting: 'Hello' } } }]);
		expect(syncResult).toBeUndefined();
		expect(syncHandler.values['en-US']).toEqual({ greeting: 'Hello' });
		const syncError = new Error('invalid language');
		syncHandler.onFile = () => {
			throw syncError;
		};
		expect(() => syncHandler.set([{ name: 'es-ES.json', file: {} }])).toThrow(syncError);

		const { handler } = createHandler();
		const onFile = handler.onFile.bind(handler);
		let release!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		handler.onFile = vi.fn((locale, file) =>
			file.file.default?.greeting === 'first' ? gate.then(() => onFile(locale, file)) : onFile(locale, file),
		);

		try {
			const completion = handler.set([
				{ name: 'en-US.json', file: { default: { greeting: 'first' } } },
				{ name: 'en-US.json', file: { default: { greeting: 'second' } } },
			]);
			expect(handler.onFile).toHaveBeenCalledTimes(1);
			expect(handler.values['en-US']).toBeUndefined();
			release();
			await completion;
			expect(handler.values['en-US']).toEqual({ greeting: 'second' });
		} finally {
			release();
		}
	});

	test('set propagates later async rejections and sync throws while stopping further files', async () => {
		for (const kind of ['reject', 'throw'] as const) {
			const { handler } = createHandler();
			const error = new Error('language hook failed');
			const onFile = handler.onFile.bind(handler);
			handler.onFile = vi.fn((locale, file) => {
				if (locale === 'en-US') return Promise.resolve(onFile(locale, file));
				if (kind === 'reject') return Promise.reject(error);
				throw error;
			});

			await expect(
				handler.set([
					{ name: 'en-US.json', file: { default: { greeting: 'Hello' } } },
					{ name: 'es-ES.json', file: {} },
					{ name: 'fr.json', file: {} },
				]),
			).rejects.toBe(error);
			expect(handler.onFile).toHaveBeenCalledTimes(2);
			expect(handler.values['en-US']).toEqual({ greeting: 'Hello' });
			expect(handler.values['es-ES']).toBeUndefined();
			expect(handler.values.fr).toBeUndefined();
		}
	});

	test('resolves default and single named exports and skips ambiguous or invalid modules', () => {
		const { handler, warn } = createHandler();

		handler.parse({
			name: 'en-US.ts',
			path: '/langs/en-US.ts',
			file: moduleNamespace({
				default: { command: { name: 'Default' } },
				named: { command: { name: 'Named' } },
			}) as never,
		});
		expect(handler.values['en-US']).toEqual({ command: { name: 'Default' } });
		expect(warn).not.toHaveBeenCalled();

		handler.parse({
			name: 'es-ES.ts',
			path: '/langs/es-ES.ts',
			file: moduleNamespace({ translations: { command: { name: 'Nombre' } } }) as never,
		});
		handler.parse({
			name: 'ambiguous.ts',
			path: '/langs/ambiguous.ts',
			file: moduleNamespace({ one: { command: { name: 'One' } }, two: { command: { name: 'Two' } } }) as never,
		});
		handler.parse({
			name: 'invalid.ts',
			path: '/langs/invalid.ts',
			file: moduleNamespace({ value: 'not an object' }) as never,
		});

		expect(handler.values['es-ES']).toEqual({ command: { name: 'Nombre' } });
		expect(handler.values.ambiguous).toBeUndefined();
		expect(handler.values.invalid).toBeUndefined();
		expect(warn).toHaveBeenCalledTimes(3);
	});

	test('awaits async onFile results while loading files', async () => {
		const tempDir = mkdtempSync(join(tmpdir(), 'seyfert-langs-'));
		try {
			writeFileSync(join(tempDir, 'en-US.json'), JSON.stringify({ greeting: 'Hello' }));
			const { handler } = createHandler();
			const onFile = handler.onFile.bind(handler);

			handler.onFile = vi.fn(async (locale, file) => {
				await Promise.resolve();
				return onFile(locale, file);
			});

			await handler.load(tempDir);

			expect(handler.values['en-US']).toEqual({ greeting: 'Hello' });
			expect(handler.onFile).toHaveBeenCalledWith(
				'en-US',
				expect.objectContaining({
					name: 'en-US.json',
					path: join(tempDir, 'en-US.json'),
				}),
			);
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});
});

describe('LangsHandler.get fallback', () => {
	test('uses the requested locale and falls back to defaultLang for missing leaf or intermediate keys', () => {
		const { handler } = createHandler();
		handler.defaultLang = 'en-US';
		handler.values['en-US'] = { greeting: 'Hello', menu: { title: 'Menu', footer: 'Bye' } };
		handler.values['es-ES'] = { menu: { title: 'Menú' } };
		const t = handler.get('es-ES') as any;

		expect(t.menu.title.get()).toBe('Menú');
		expect(t.greeting.get()).toBe('Hello');
		expect(t.menu.footer.get()).toBe('Bye');

		handler.values['es-ES'] = {};
		expect((handler.get('es-ES') as any).menu.footer.get()).toBe('Bye');
	});
});
