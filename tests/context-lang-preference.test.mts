import { describe, expect, test, vi } from 'vitest';
import { CommandContext } from '../src/commands/applications/chatcontext';
import { EntryPointContext } from '../src/commands/applications/entrycontext';
import { MenuCommandContext } from '../src/commands/applications/menucontext';
import { ComponentContext } from '../src/components/componentcontext';
import { ModalContext } from '../src/components/modalcontext';

const interactionContextCases = [
	['CommandContext', CommandContext.prototype],
	['ComponentContext', ComponentContext.prototype],
	['ModalContext', ModalContext.prototype],
	['MenuCommandContext', MenuCommandContext.prototype],
	['EntryPointContext', EntryPointContext.prototype],
] as const;

function createClient(preferGuildLocale: boolean, defaultLang?: string) {
	return {
		langs: {
			defaultLang,
			preferGuildLocale,
		},
		t: vi.fn((locale: string) => locale),
	};
}

function createContext(prototype: object, client: ReturnType<typeof createClient>, interaction?: object) {
	const context = Object.create(prototype);
	context.client = client;
	context.interaction = interaction;
	return context;
}

describe('context lang locale preference', () => {
	test('interaction contexts respect preferGuildLocale', () => {
		const interaction = { guildLocale: 'fr-FR', locale: 'es-ES' };
		for (const [_name, prototype] of interactionContextCases) {
			const defaultClient = createClient(false, 'default-lang');
			expect(createContext(prototype, defaultClient, interaction).t).toBe('es-ES');
			expect(defaultClient.t).toHaveBeenCalledWith('es-ES');

			const guildClient = createClient(true, 'default-lang');
			expect(createContext(prototype, guildClient, interaction).t).toBe('fr-FR');
			expect(guildClient.t).toHaveBeenCalledWith('fr-FR');
		}
	});

	test('prefix CommandContext falls back to defaultLang then en-US', () => {
		const withDefault = createClient(true, 'default-lang');
		expect(createContext(CommandContext.prototype, withDefault).t).toBe('default-lang');
		expect(withDefault.t).toHaveBeenCalledWith('default-lang');

		const withoutDefault = createClient(true);
		expect(createContext(CommandContext.prototype, withoutDefault).t).toBe('en-US');
		expect(withoutDefault.t).toHaveBeenCalledWith('en-US');
	});
});
