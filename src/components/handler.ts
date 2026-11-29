import type {
	ComponentCallback,
	ComponentOnErrorCallback,
	ComponentRefreshCallback,
	ComponentStopCallback,
	ListenerOptions,
	ModalSubmitCallback,
} from '../builders/types';
import { runContextScopes } from '../client/plugins';
import { LimitedCollection } from '../collection';
import { BaseCommand, type MiddlewareStage, type ResolvedRegisteredMiddlewares, type UsingClient } from '../commands';
import { middlewareStages } from '../commands/applications/middlewares';
import type { FileLoaded } from '../commands/handler';
import {
	BaseHandler,
	type HandlerReloadResult,
	isCloudflareWorker,
	type Logger,
	magicImport,
	type OnFailCallback,
	SeyfertError,
} from '../common';
import type { ComponentInteraction, ModalSubmitInteraction, StringSelectMenuInteraction } from '../structures';
import { ComponentCommand, InteractionCommandType } from './componentcommand';
import type { ComponentContext } from './componentcontext';
import { matchesCustomId } from './customId';
import { ModalCommand } from './modalcommand';
import type { ModalContext } from './modalcontext';

type PluginComponentLoadOptionsProvider = {
	createPluginComponentLoadOptions?: () => ComponentLoadOptions;
};
type ComponentSetTransformer = (component: ComponentCommands) => ComponentCommands | false | void;

type UserMatches = string | string[] | RegExp;
type COMPONENTS = {
	components: { match: MatchCallback; callback: ComponentCallback }[];
	options?: ListenerOptions;
	messageId: string;
	channelId: string;
	guildId: string | undefined;
	idle?: NodeJS.Timeout;
	timeout?: NodeJS.Timeout;
	onError?: ComponentOnErrorCallback;
	__run: (customId: UserMatches, callback: ComponentCallback) => any;
};

export type MatchCallback = (str: string) => boolean;
export type CollectorInteraction = ComponentInteraction | StringSelectMenuInteraction;
export type ComponentCommands = ComponentCommand | ModalCommand;
export interface CreateComponentCollectorResult {
	run<T extends CollectorInteraction = CollectorInteraction>(
		customId: UserMatches,
		callback: ComponentCallback<T>,
	): void;
	stop(reason?: string): void;
	waitFor<T extends CollectorInteraction = CollectorInteraction>(
		customId: UserMatches,
		timeout?: number,
	): Promise<T | null>;
	resetTimeouts(): void;
}

export class ComponentHandler extends BaseHandler {
	onFail: OnFailCallback = err => this.logger.warn('<Client>.components.onFail', err);
	readonly values = new Map<string, COMPONENTS>();
	// 10 minutes of timeout by default, because discord doesnt send an event when the user cancels the modal
	readonly modals = new LimitedCollection<string, ModalSubmitCallback>({ expire: 60e3 * 10 });
	readonly commands: ComponentCommands[] = [];
	filter = (path: string) => path.endsWith('.js') || (!path.endsWith('.d.ts') && path.endsWith('.ts'));

	constructor(
		logger: Logger,
		protected client: UsingClient,
	) {
		super(logger);
	}

	private createMatchCallback(match: UserMatches): MatchCallback {
		if (Array.isArray(match)) return str => match.includes(str);
		return str => matchesCustomId(match, str);
	}

	createComponentCollector(
		messageId: string,
		channelId: string,
		guildId: string | undefined,
		options: ListenerOptions = {},
		components: COMPONENTS['components'] = [],
	): CreateComponentCollectorResult {
		this.clearValue(messageId);
		this.values.set(messageId, {
			messageId,
			channelId,
			guildId,
			options,
			components,
			idle:
				options.idle && options.idle > 0
					? setTimeout(() => {
							const old = this.clearValue(messageId);
							if (!old) return;
							options.onStop?.('idle', () => {
								this.createComponentCollector(messageId, channelId, guildId, options, old.components);
							});
						}, options.idle)
					: undefined,
			timeout:
				options.timeout && options.timeout > 0
					? setTimeout(() => {
							const old = this.clearValue(messageId);
							if (!old) return;
							options.onStop?.('timeout', () => {
								this.createComponentCollector(messageId, channelId, guildId, options, old.components);
							});
						}, options.timeout)
					: undefined,
			__run: (customId, callback) => {
				if (this.values.has(messageId)) {
					this.values.get(messageId)!.components.push({
						callback,
						match: this.createMatchCallback(customId),
					});
				}
			},
			onError: options.onError,
		});

		return {
			//@ts-expect-error generic
			run: this.values.get(messageId)!.__run,
			stop: (reason?: string) => {
				const old = this.clearValue(messageId);
				if (!old) return;
				options.onStop?.(reason, () => {
					this.createComponentCollector(messageId, channelId, guildId, options, old.components);
				});
			},
			waitFor: (customId, timeout) =>
				new Promise(resolve => {
					const collector = this.values.get(messageId);
					if (!collector) return resolve(null);

					let nodeTimeout: NodeJS.Timeout | undefined;
					let cleaned = false;
					const component: COMPONENTS['components'][number] = {
						callback: interaction => {
							cleanup();
							//@ts-expect-error generic
							resolve(interaction);
						},
						match: this.createMatchCallback(customId),
					};
					const cleanup = () => {
						if (cleaned) return;
						cleaned = true;
						clearTimeout(nodeTimeout);

						const index = collector.components.indexOf(component);
						if (index !== -1) collector.components.splice(index, 1);
					};

					collector.components.push(component);

					if (timeout && timeout > 0)
						nodeTimeout = setTimeout(() => {
							cleanup();
							resolve(null);
						}, timeout);
				}),
			resetTimeouts: () => {
				this.resetTimeouts(messageId);
			},
		};
	}

	async onComponent(id: string, interaction: ComponentInteraction) {
		const row = this.values.get(id)!;
		const component = row?.components?.find(x => x.match(interaction.customId));
		if (!component) return;
		if (row.options?.filter) {
			if (!(await row.options.filter(interaction))) return row.options.onPass?.(interaction);
		}
		row.idle?.refresh();

		const stop: ComponentStopCallback = reason => {
			this.clearValue(id);
			row.options?.onStop?.(reason ?? 'stop', () => {
				this.createComponentCollector(row.messageId, row.channelId, row.guildId, row.options, row.components);
			});
		};

		const refresh: ComponentRefreshCallback = () => {
			this.resetTimeouts(id);
		};

		try {
			await component.callback(interaction, stop, refresh);
		} catch (err) {
			try {
				if (row.onError) {
					await row.onError(interaction, err, stop, refresh);
				} else {
					this.client.logger.error('<Client>.components.onComponent', err);
				}
			} catch (err) {
				this.client.logger.error('<Client>.components.onComponent', err);
			}
		}
	}

	hasComponent(id: string, customId: string) {
		return this.values.get(id)?.components?.some(x => x.match(customId));
	}

	resetTimeouts(id: string) {
		const listener = this.values.get(id);
		if (listener) {
			listener.timeout?.refresh();
			listener.idle?.refresh();
		}
	}

	hasModal(interaction: ModalSubmitInteraction) {
		return this.modals.has(interaction.user.id);
	}

	onModalSubmit(interaction: ModalSubmitInteraction) {
		const callback = this.modals.get(interaction.user.id);
		this.modals.delete(interaction.user.id);
		return callback?.(interaction);
	}

	deleteValue(id: string, reason?: string) {
		const component = this.clearValue(id);
		if (!component) return;
		component.options?.onStop?.(reason, () => {
			this.createComponentCollector(
				component.messageId,
				component.channelId,
				component.guildId,
				component.options,
				component.components,
			);
		});
	}

	clearValue(id: string) {
		const component = this.values.get(id);
		if (!component) return;
		clearTimeout(component.timeout);
		clearTimeout(component.idle);
		this.values.delete(id);
		return component;
	}

	establishDefaults(component: ComponentCommands) {
		component.props ??= this.client.options.commands?.defaults?.props ?? {};
		const is = component instanceof ModalCommand ? 'modals' : 'components';
		component.onInternalError ??= this.client.options?.[is]?.defaults?.onInternalError;
		component.onMiddlewaresError ??= this.client.options?.[is]?.defaults?.onMiddlewaresError;
		component.onRunError ??= this.client.options?.[is]?.defaults?.onRunError;
		component.onAfterRun ??= this.client.options?.[is]?.defaults?.onAfterRun;
		component.onBeforeMiddlewares ??= this.client.options?.[is]?.defaults?.onBeforeMiddlewares;
	}

	private normalizeLoadOptions(options?: ComponentSetTransformer | ComponentLoadOptions): ComponentLoadOptions {
		return typeof options === 'function' ? { transform: (_kind, component) => options(component) } : (options ?? {});
	}

	private materializeComponent(value: SeteableComponentCommand, options: ComponentLoadOptions = {}, filePath?: string) {
		const component = this.callback(value, options.create);
		if (!(component instanceof ModalCommand || component instanceof ComponentCommand)) return false;
		return this.prepareComponent(component, options, filePath);
	}

	private prepareComponent(component: ComponentCommands, options: ComponentLoadOptions, filePath?: string) {
		this.establishDefaults(component);
		if (filePath) component.__filePath = filePath;
		const kind = component instanceof ModalCommand ? 'modal' : 'component';
		const wrapped = options.transform?.(kind, component) ?? component;
		if (!wrapped) return false;
		if (wrapped !== component) {
			component = wrapped;
			component.__filePath ??= filePath;
			this.establishDefaults(component);
		}
		return component;
	}

	set(instances: SeteableComponentCommand[], optionsOrTransform?: ComponentSetTransformer | ComponentLoadOptions) {
		const options = this.normalizeLoadOptions(optionsOrTransform);
		const added: ComponentCommands[] = [];
		for (const i of instances) {
			let component: ReturnType<typeof this.callback>;
			try {
				component = this.materializeComponent(i, options);
				if (!component) continue;
			} catch (e) {
				this.logger.warn(e, i);
				continue;
			}
			this.commands.push(component);
			added.push(component);
		}
		return added;
	}

	async load(componentsDir: string, options: ComponentLoadOptions = {}) {
		const paths = await this.loadFilesK<FileLoaded<HandleableComponentCommand>>(await this.getFiles(componentsDir));

		for (const { components, file } of paths.map(x => ({ components: this.onFile(x.file), file: x }))) {
			if (!components) continue;
			for (const value of components) {
				let component: ReturnType<typeof this.callback>;
				try {
					component = this.callback(value, options.create);
					if (!component) continue;
				} catch (e) {
					if (e instanceof Error && e.message.includes('is not a constructor')) {
						this.logger.warn(
							`${file.path
								.split(process.cwd())
								.slice(1)
								.join(process.cwd())} doesn't export the class by \`export default <ComponentCommand>\``,
						);
					} else this.logger.warn(e, value);
					continue;
				}
				if (!(component instanceof ModalCommand || component instanceof ComponentCommand)) continue;
				const prepared = this.prepareComponent(component, options, file.path);
				if (prepared) this.commands.push(prepared);
			}
		}
	}

	async reload(path: string) {
		if (!this.client.components) return;
		if (isCloudflareWorker()) {
			throw new SeyfertError('RELOAD_NOT_SUPPORTED', {
				metadata: { detail: 'Reload in Cloudflare worker is not supported' },
			});
		}
		const component = this.client.components.commands.find(
			x =>
				x.__filePath?.endsWith(`${path}.js`) ||
				x.__filePath?.endsWith(`${path}.ts`) ||
				x.__filePath?.endsWith(path) ||
				x.__filePath === path,
		);
		if (!component?.__filePath) return null;
		try {
			const reloaded = await this.reloadFile(component.__filePath);
			// A plugin transform that removed every component reports no reload, as before.
			return reloaded.components.length ? reloaded.imported : null;
		} catch (error) {
			if (!SeyfertError.is(error, 'RELOAD_EMPTY')) throw error;
			this.logger.warn(error.message, component.__filePath);
			return null;
		}
	}

	/**
	 * Reloads a component file the way `load()` reads it, through `onFile`, so a file can export several
	 * components. Every entry from the file is replaced, in place, by what it exports now. A file that fails to
	 * import or exports nothing loadable keeps its previous entries.
	 */
	private async reloadFile(filePath: string) {
		delete require.cache[require.resolve(filePath)];
		const imported = await magicImport(filePath);
		// Preserve direct CommonJS exports for files registered before the handler sees them.
		const direct =
			typeof imported === 'function' || imported instanceof ComponentCommand || imported instanceof ModalCommand;
		const file = direct && imported.default == null ? { ...imported, default: imported } : (imported ?? {});
		const options = (this.client as PluginComponentLoadOptionsProvider).createPluginComponentLoadOptions?.() ?? {};
		const components: ComponentCommands[] = [];
		let exported = 0;
		for (const value of this.onFile(file) ?? []) {
			let instance: ReturnType<typeof this.callback>;
			try {
				instance = this.callback(value, options.create);
			} catch (e) {
				this.logger.warn(e, value);
				continue;
			}
			if (!(instance instanceof ModalCommand || instance instanceof ComponentCommand)) continue;
			exported++;
			// A plugin transform may still remove it on purpose, unlike a file that exports nothing.
			const component = this.prepareComponent(instance, options, filePath);
			if (component) components.push(component);
		}
		if (!exported) {
			throw new SeyfertError('RELOAD_EMPTY', { metadata: { path: filePath } });
		}
		const index = this.commands.findIndex(x => x.__filePath === filePath);
		for (let i = this.commands.length - 1; i >= 0; i--) {
			if (this.commands[i].__filePath === filePath) this.commands.splice(i, 1);
		}
		this.commands.splice(index === -1 ? this.commands.length : index, 0, ...components);
		return { imported: imported.default ?? imported, components };
	}

	/**
	 * Reloads every loaded component file and reports which files reloaded and which failed or exported nothing.
	 * Failed files keep their previous components. With `stopIfFail`, it stops at the first failed file and throws a
	 * `RELOAD_FAILED` error carrying the report instead of returning it.
	 */
	async reloadFiles(stopIfFail = true): Promise<HandlerReloadResult> {
		if (isCloudflareWorker()) {
			throw new SeyfertError('RELOAD_NOT_SUPPORTED', {
				metadata: { detail: 'Reload in Cloudflare worker is not supported' },
			});
		}
		const result: HandlerReloadResult = { reloaded: [], failed: [] };
		const files = new Set(this.commands.flatMap(x => (x.__filePath ? [x.__filePath] : [])));
		for (const path of files) {
			try {
				await this.reloadFile(path);
				result.reloaded.push(path);
			} catch (error) {
				result.failed.push({ path, error });
				if (stopIfFail) break;
				this.logger.warn('Component file could not be reloaded; keeping its previous components', path, error);
			}
		}
		if (stopIfFail && result.failed.length) {
			throw new SeyfertError('RELOAD_FAILED', {
				metadata: { ...result, detail: `${result.failed.length} component file(s) could not be reloaded.` },
				cause: result.failed[0].error,
			});
		}
		return result;
	}

	async reloadAll(stopIfFail = true) {
		await this.reloadFiles(stopIfFail);
	}

	async execute(i: ComponentCommands, context: ComponentContext | ModalContext) {
		return runContextScopes(context.client.options.contextScopes, context, async () => {
			try {
				for (const stage of middlewareStages) {
					// Components have no permission or option phase; the hook keeps its place right before `afterOptions`.
					if (stage === 'afterOptions') await i.onBeforeMiddlewares?.(context as never);
					if (!(await this.runMiddlewareStage(i, context, stage))) return;
				}

				try {
					await i.run(context as never);
					await i.onAfterRun?.(context as never, undefined);
				} catch (error) {
					await i.onRunError?.(context as never, error);
					await i.onAfterRun?.(context as never, error);
				}
			} catch (error) {
				try {
					await i.onInternalError?.(this.client, i as never, error);
				} catch (err) {
					this.client.logger.error(`[${i.customId ?? 'Component/Modal command'}] Internal error:`, err);
				}
			}
		});
	}

	private async runMiddlewareStage(
		i: ComponentCommands,
		context: ComponentContext | ModalContext,
		stage: MiddlewareStage,
	): Promise<boolean> {
		for (const [middlewares, global] of [
			[(context.client.options?.globalMiddlewares ?? []) as readonly (keyof ResolvedRegisteredMiddlewares)[], true],
			[i.middlewares, false],
		] as const) {
			const result = await BaseCommand.__runMiddlewares(context, middlewares, global, stage);
			if (result.pass) return false;
			if ('error' in result) {
				await i.onMiddlewaresError?.(
					context as never,
					result.error ?? 'Unknown error',
					result.metadata ?? { middleware: 'unknown', scope: global ? 'global' : 'command', stage },
				);
				return false;
			}
		}
		return true;
	}

	async executeComponent(context: ComponentContext) {
		for (const i of this.commands) {
			try {
				if (
					i.type === InteractionCommandType.COMPONENT &&
					i.cType === context.interaction.componentType &&
					(await i._filter(context))
				) {
					context.command = i;
					await this.execute(i, context);
				}
			} catch (e) {
				await this.onFail(e);
			}
		}
	}

	async executeModal(context: ModalContext) {
		for (const i of this.commands) {
			try {
				if (i.type === InteractionCommandType.MODAL && (await i._filter(context))) {
					context.command = i;
					await this.execute(i, context);
				}
			} catch (e) {
				await this.onFail(e);
			}
		}
	}

	onFile(file: FileLoaded<HandleableComponentCommand>): HandleableComponentCommand[] | undefined {
		return file.default ? [file.default] : undefined;
	}

	callback(file: SeteableComponentCommand, create?: ComponentLoadCreator): ComponentCommands | false {
		if (typeof file !== 'function') return file;
		const kind = file.prototype instanceof ModalCommand ? 'modal' : 'component';
		return create?.(kind, file, () => new file()) ?? new file();
	}
}

export type HandleableComponentCommand = (new () => ComponentCommand) | (new () => ModalCommand);
export type SeteableComponentCommand = HandleableComponentCommand | ComponentCommands;
export type ComponentLoadKind = 'component' | 'modal';
export type ComponentLoadCreator = <T extends HandleableComponentCommand>(
	kind: ComponentLoadKind,
	constructor: T,
	next: () => InstanceType<T>,
) => InstanceType<T>;
export type ComponentLoadTransformer = (
	kind: ComponentLoadKind,
	component: ComponentCommands,
) => ComponentCommands | false | void;
export interface ComponentLoadOptions {
	create?: ComponentLoadCreator;
	transform?: ComponentLoadTransformer;
}
