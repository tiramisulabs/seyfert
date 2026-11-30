import { promises } from 'node:fs';
import { dirname } from 'node:path';
import type { HandlerReloadResult, Logger, NulleableCoalising, OmitInsert } from '../common';
import { BaseHandler, isCloudflareWorker, magicImport, SeyfertError } from '../common';
import { PermissionsBitField } from '../structures/extra/Permissions';
import {
	type APIApplicationCommandAttachmentOption,
	type APIApplicationCommandChannelOption,
	type APIApplicationCommandIntegerOption,
	type APIApplicationCommandNumberOption,
	type APIApplicationCommandOption,
	type APIApplicationCommandStringOption,
	type APIApplicationCommandSubcommandGroupOption,
	type APIApplicationCommandSubcommandOption,
	ApplicationCommandOptionType,
	Locale,
	type LocaleString,
	type LocalizationMap,
} from '../types';
import { Command, type CommandOption, SubCommand } from './applications/chat';
import { EntryPointCommand } from './applications/entryPoint';
import { ContextMenuCommand } from './applications/menu';
import { IgnoreCommand, type UsingClient } from './applications/shared';

type PluginCommandLoadOptionsProvider = {
	createPluginCommandLoadOptions?: () => CommandLoadOptions;
};

export class CommandHandler extends BaseHandler {
	values: (Command | ContextMenuCommand)[] = [];
	entryPoint: EntryPointCommand | null = null;

	filter = (path: string) => path.endsWith('.js') || (!path.endsWith('.d.ts') && path.endsWith('.ts'));

	constructor(
		protected logger: Logger,
		protected client: UsingClient,
	) {
		super(logger);
	}

	async reload(resolve: string | Command) {
		if (isCloudflareWorker()) {
			throw new SeyfertError('RELOAD_NOT_SUPPORTED', {
				metadata: { detail: 'Reload in Cloudflare worker is not supported' },
			});
		}
		const command = typeof resolve === 'string' ? this.values.find(x => x.name === resolve) : resolve;
		if (!command?.__filePath) return null;
		const filePath = command.__filePath;
		const previous = [...this.values, this.entryPoint].filter(value => value?.__filePath === filePath);
		const allowRename =
			previous.length === 1 && previous[0]?.name === command.name && previous[0].type === command.type;
		try {
			const { commands, exported } = await this.reloadFile(filePath);
			const match = commands.find(value => value.name === command.name && value.type === command.type);
			// Keep renames working for files with one command before and after the reload.
			return match ?? (allowRename && exported === 1 ? commands[0] : undefined) ?? null;
		} catch (error) {
			if (!SeyfertError.is(error, 'RELOAD_EMPTY')) throw error;
			this.logger.warn(error.message, command.__filePath);
			return null;
		}
	}

	/**
	 * Reloads a command file the way `load()` reads it, through `onFile`, so a file can export several commands.
	 * Every command from the file is replaced, in place, by what it exports now, with the plugin load options
	 * applied to each; a transform returning `false` still removes its command. A file that fails to import or
	 * exports no command keeps its previous commands. As before this method existed, an `@AutoLoad` command's
	 * directory is not scanned again, so the reloaded command comes back without its auto-loaded subcommands.
	 */
	private async reloadFile(filePath: string) {
		delete require.cache[require.resolve(filePath)];
		const imported = await magicImport(filePath);
		// Preserve direct CommonJS exports for files registered before the handler sees them.
		const direct =
			typeof imported === 'function' ||
			imported instanceof Command ||
			imported instanceof ContextMenuCommand ||
			imported instanceof EntryPointCommand;
		const file = direct && imported.default == null ? { ...imported, default: imported } : (imported ?? {});
		const options = (this.client as PluginCommandLoadOptionsProvider).createPluginCommandLoadOptions?.() ?? {};
		const commands: (Command | ContextMenuCommand | EntryPointCommand)[] = [];
		let exported = 0;
		for (const value of this.onFile(file) ?? []) {
			let commandInstance: ReturnType<typeof this.onCommand>;
			try {
				commandInstance = this.onCommand(value, options.create);
			} catch (e) {
				this.logger.warn(e, value);
				continue;
			}
			// Like the component path, only real commands count; anything else means the file exported nothing usable.
			if (
				!(
					commandInstance instanceof Command ||
					commandInstance instanceof ContextMenuCommand ||
					commandInstance instanceof EntryPointCommand
				)
			)
				continue;
			commandInstance.__filePath = filePath;
			let prepared = this.prepareCommand(commandInstance);
			if (!prepared) continue;
			exported++;
			const transformed = options.transform?.(prepared);
			if (transformed === false) continue;
			const wrapped = transformed ?? prepared;
			if (wrapped !== prepared) {
				wrapped.__filePath ??= filePath;
				prepared = this.prepareCommand(wrapped);
				if (!prepared) continue;
			}
			commands.push(prepared as Command | ContextMenuCommand | EntryPointCommand);
		}
		if (!exported) {
			throw new SeyfertError('RELOAD_EMPTY', { metadata: { path: filePath } });
		}

		const index = this.values.findIndex(x => x.__filePath === filePath);
		for (let i = this.values.length - 1; i >= 0; i--) {
			if (this.values[i].__filePath === filePath) this.values.splice(i, 1);
		}
		if (this.entryPoint?.__filePath === filePath) this.entryPoint = null;
		const reloaded: (Command | ContextMenuCommand)[] = [];
		for (const prepared of commands) {
			if ('handler' in prepared && prepared.handler) this.entryPoint = prepared as EntryPointCommand;
			else reloaded.push(prepared as Command | ContextMenuCommand);
		}
		this.values.splice(index === -1 ? this.values.length : index, 0, ...reloaded);
		return { commands, exported };
	}

	/**
	 * Reloads every loaded command file and reports which files reloaded and which failed or exported nothing.
	 * Failed files keep their previous commands. With `stopIfFail`, it stops at the first failed file and throws a
	 * `RELOAD_FAILED` error carrying the report instead of returning it.
	 */
	async reloadFiles(stopIfFail = true): Promise<HandlerReloadResult> {
		if (isCloudflareWorker()) {
			throw new SeyfertError('RELOAD_NOT_SUPPORTED', {
				metadata: { detail: 'Reload in Cloudflare worker is not supported' },
			});
		}
		const result: HandlerReloadResult = { reloaded: [], failed: [] };
		const files = new Set([...this.values, this.entryPoint].flatMap(x => (x?.__filePath ? [x.__filePath] : [])));
		for (const path of files) {
			try {
				await this.reloadFile(path);
				result.reloaded.push(path);
			} catch (error) {
				result.failed.push({ path, error });
				if (stopIfFail) break;
				this.logger.warn('Command file could not be reloaded; keeping its previous commands', path, error);
			}
		}
		if (stopIfFail && result.failed.length) {
			throw new SeyfertError('RELOAD_FAILED', {
				metadata: { ...result, detail: `${result.failed.length} command file(s) could not be reloaded.` },
				cause: result.failed[0].error,
			});
		}
		return result;
	}

	async reloadAll(stopIfFail = true) {
		await this.reloadFiles(stopIfFail);
	}

	protected shouldUploadLocales(locales?: LocalizationMap | null, cachedLocales?: LocalizationMap | null) {
		if (!(locales || cachedLocales)) return false;
		if (!locales && cachedLocales) return true;
		if (locales && !cachedLocales) return true;
		if (!(locales && cachedLocales)) return true;

		const localesEntries = Object.entries(locales);
		const cachedLocalesEntries = Object.entries(cachedLocales);
		if (localesEntries.length !== cachedLocalesEntries.length) return true;

		for (const [key, value] of localesEntries) {
			const cached = cachedLocalesEntries.find(x => x[0] === key);
			if (!cached) return true;
			if (value !== cached[1]) return true;
		}

		return false;
	}

	protected shouldUploadChoices(option: APIApplicationCommandOption, cached: APIApplicationCommandOption) {
		const optionChoiceable = option as
			| APIApplicationCommandStringOption
			| APIApplicationCommandIntegerOption
			| APIApplicationCommandNumberOption;
		const cachedChoiceable = cached as
			| APIApplicationCommandStringOption
			| APIApplicationCommandIntegerOption
			| APIApplicationCommandNumberOption;

		if (!(optionChoiceable.choices?.length && cachedChoiceable.choices?.length)) return false;
		if (optionChoiceable.choices.length !== cachedChoiceable.choices.length) return true;

		return !optionChoiceable.choices.every((choice, index) => {
			const cachedChoice = cachedChoiceable.choices![index];
			return (
				choice.name === cachedChoice.name &&
				choice.value === cachedChoice.value &&
				!this.shouldUploadLocales(choice.name_localizations, cachedChoice.name_localizations)
			);
		});
	}

	protected shouldUploadOption(option: APIApplicationCommandOption, cached: APIApplicationCommandOption) {
		if (option.description !== cached.description) return true;
		if (option.type !== cached.type) return true;
		if (option.required !== cached.required) return true;
		if (option.name !== cached.name) return true;
		//TODO: locales

		if (this.shouldUploadLocales(option.name_localizations, cached.name_localizations)) return true;
		if (this.shouldUploadLocales(option.description_localizations, cached.description_localizations)) return true;

		switch (option.type) {
			case ApplicationCommandOptionType.String:
				return (
					option.min_length !== (cached as APIApplicationCommandStringOption).min_length ||
					option.max_length !== (cached as APIApplicationCommandStringOption).max_length ||
					!!option.autocomplete !== !!(cached as APIApplicationCommandStringOption).autocomplete ||
					this.shouldUploadChoices(option, cached)
				);
			case ApplicationCommandOptionType.Channel:
				{
					if (option.channel_types?.length !== (cached as APIApplicationCommandChannelOption).channel_types?.length)
						return true;
					if ('channel_types' in option && 'channel_types' in cached) {
						if (!(option.channel_types && cached.channel_types)) return true;
						return option.channel_types.some(ct => !cached.channel_types!.includes(ct));
					}
				}
				break;
			case ApplicationCommandOptionType.Subcommand:
			case ApplicationCommandOptionType.SubcommandGroup:
				{
					if (
						option.options?.length !==
						(cached as APIApplicationCommandSubcommandOption | APIApplicationCommandSubcommandGroupOption).options
							?.length
					) {
						return true;
					}
					if (
						option.options &&
						(cached as APIApplicationCommandSubcommandOption | APIApplicationCommandSubcommandGroupOption).options
					)
						for (const i of option.options) {
							const cachedOption = (
								cached as APIApplicationCommandSubcommandOption | APIApplicationCommandSubcommandGroupOption
							).options!.find(x => x.name === i.name);
							if (!cachedOption) return true;
							if (this.shouldUploadOption(i, cachedOption)) return true;
						}
				}
				break;
			case ApplicationCommandOptionType.Integer:
			case ApplicationCommandOptionType.Number:
				return (
					option.min_value !== (cached as APIApplicationCommandIntegerOption).min_value ||
					option.max_value !== (cached as APIApplicationCommandIntegerOption).max_value ||
					!!option.autocomplete !== !!(cached as APIApplicationCommandIntegerOption).autocomplete ||
					this.shouldUploadChoices(option, cached)
				);
			case ApplicationCommandOptionType.Attachment:
				{
					const cachedAttachment = cached as APIApplicationCommandAttachmentOption;
					if (option.file_types?.length !== cachedAttachment.file_types?.length) return true;
					if (option.file_types && cachedAttachment.file_types) {
						const fileTypes = [...option.file_types].sort();
						const cachedFileTypes = [...cachedAttachment.file_types].sort();
						return fileTypes.some((fileType, index) => fileType !== cachedFileTypes[index]);
					}
				}
				break;
			case ApplicationCommandOptionType.Boolean:
			case ApplicationCommandOptionType.Mentionable:
			case ApplicationCommandOptionType.Role:
			case ApplicationCommandOptionType.User:
				break;
		}

		return false;
	}

	/**
	 * Tells whether a scope has to be uploaded again, comparing its commands with the ones the cache file recorded
	 * for it. `commands` are the commands expected in the scope and default to the ones declared for it;
	 * `uploadCommands({ guildId })` passes them because it registers commands without a `guildId` in a guild. A
	 * missing cache file is created, but with `commands` it stays empty and recording the upload is left to the caller.
	 */
	async shouldUpload(file: string, guildId?: string, commands?: readonly (Command | ContextMenuCommand)[]) {
		const values =
			commands ??
			this.values.filter(x => {
				if ('ignore' in x && x.ignore === IgnoreCommand.Slash) return false;
				if (!guildId) return !x.guildId?.length;

				return x.guildId?.includes(guildId);
			});
		if (
			!(await promises.access(file).then(
				() => true,
				() => false,
			))
		) {
			// With explicit commands the caller records the upload once it is done, so nothing is recorded yet. Writing
			// them here would list them under every scope they are declared for and hide the upload still pending in a
			// guild checked afterwards.
			await promises.writeFile(file, JSON.stringify(commands ? [] : values.map(x => x.toJSON())));
			return true;
		}

		const cachedCommands = (
			JSON.parse((await promises.readFile(file)).toString()) as (
				| ReturnType<Command['toJSON']>
				| ReturnType<ContextMenuCommand['toJSON']>
			)[]
		).filter(x => {
			if (!guildId) return !x.guild_id?.length;
			return x.guild_id?.includes(guildId);
		});

		if (cachedCommands.length !== values.length) return true;

		for (const command of values.map(x => x.toJSON())) {
			const cached = cachedCommands.find(x => {
				if (x.name !== command.name) return false;
				if (command.guild_id) return command.guild_id.every(id => x.guild_id?.includes(id));
				return true;
			});
			if (!cached) return true;
			if (cached.description !== command.description) return true;
			if (cached.default_member_permissions !== command.default_member_permissions) return true;
			if (cached.type !== command.type) return true;
			if (cached.nsfw !== command.nsfw) return true;

			if (!!('options' in cached) !== !!('options' in command)) return true;
			if (!!cached.contexts !== !!command.contexts) return true;
			if (!!cached.integration_types !== !!command.integration_types) return true;
			if (this.shouldUploadLocales(command.name_localizations, cached.name_localizations)) return true;
			if (this.shouldUploadLocales(command.description_localizations, cached.description_localizations)) return true;

			if ('contexts' in command && 'contexts' in cached) {
				if (command.contexts.length !== cached.contexts.length) return true;
				if (command.contexts && cached.contexts) {
					if (command.contexts.some(ctx => !cached.contexts!.includes(ctx))) return true;
				}
			}

			if ('integration_types' in command && 'integration_types' in cached) {
				if (command.integration_types.length !== cached.integration_types.length) return true;
				if (command.integration_types && cached.integration_types) {
					if (command.integration_types.some(ctx => !cached.integration_types!.includes(ctx))) return true;
				}
			}

			if ('options' in command && 'options' in cached) {
				if (command.options.length !== cached.options.length) return true;
				for (const option of command.options) {
					const cachedOption = cached.options.find(x => x.name === option.name);
					if (!cachedOption) return true;
					if (this.shouldUploadOption(option, cachedOption)) return true;
				}
			}
		}

		return false;
	}

	private prepareCommand(commandInstance: HandleableCommandInstance) {
		if (commandInstance instanceof SubCommand) return false;
		commandInstance.props ??= this.client.options.commands?.defaults?.props ?? {};
		const isCommand = this.stablishCommandDefaults(commandInstance);
		if (isCommand) {
			for (const option of isCommand.options ?? []) {
				if (option instanceof SubCommand) this.stablishSubCommandDefaults(isCommand, option);
			}
			this.checkSubCommandsLimit(isCommand);
		} else this.stablishContextCommandDefaults(commandInstance);
		this.parseLocales(commandInstance);
		return commandInstance;
	}

	checkSubCommandsLimit(command: Command) {
		const counts: Record<string, number> = {};
		for (const option of command.options ?? []) {
			if (!(option instanceof SubCommand)) continue;
			const group = option.group ?? '';
			counts[group] = (counts[group] ?? 0) + 1;
		}
		for (const group in counts) {
			if (counts[group] > 25) {
				this.logger.warn(
					`Command "${command.name}"${group ? ` group "${group}"` : ''} has ${counts[group]} subcommands, exceeding Discord's limit of 25.`,
				);
			}
		}
	}

	private normalizeLoadOptions(options?: CommandLoadTransformer | CommandLoadOptions): CommandLoadOptions {
		return typeof options === 'function' ? { transform: options } : (options ?? {});
	}

	set(commands: SeteableCommand[], optionsOrTransform?: CommandLoadTransformer | CommandLoadOptions) {
		const options = this.normalizeLoadOptions(optionsOrTransform);
		const added: (Command | ContextMenuCommand | EntryPointCommand)[] = [];
		this.values ??= [];
		for (const command of commands) {
			let commandInstance: ReturnType<typeof this.onCommand>;
			try {
				commandInstance = this.onCommand(command, options.create);
				if (!commandInstance) continue;
			} catch (e) {
				this.logger.warn(`${command.name} isn't a resolvable command`);
				this.logger.error(e);
				continue;
			}
			const prepared = this.prepareCommand(commandInstance);
			if (!prepared) continue;
			const wrapped = options.transform?.(prepared) ?? prepared;
			if (!wrapped) continue;
			commandInstance = wrapped === prepared ? prepared : this.prepareCommand(wrapped);
			if (!commandInstance) continue;
			if ('handler' in commandInstance && commandInstance.handler) {
				this.entryPoint = commandInstance as EntryPointCommand;
				added.push(commandInstance as EntryPointCommand);
			} else {
				this.values.push(commandInstance as Command | ContextMenuCommand);
				added.push(commandInstance as Command | ContextMenuCommand);
			}
		}
		return added;
	}

	async load(commandsDir: string, client: UsingClient, options: CommandLoadOptions = {}) {
		const result = await this.loadFilesK<FileLoaded<null>>(await this.getFiles(commandsDir));
		this.values = [];

		for (const { commands, file } of result.map(x => ({ commands: this.onFile(x.file), file: x }))) {
			if (!commands) continue;
			for (const command of commands) {
				let commandInstance: ReturnType<typeof this.onCommand>;
				try {
					commandInstance = this.onCommand(command, options.create);
					if (!commandInstance) continue;
				} catch (e) {
					if (e instanceof Error && e.message.includes('is not a constructor')) {
						this.logger.warn(
							`${file.path
								.split(process.cwd())
								.slice(1)
								.join(process.cwd())} doesn't export the class by \`export default <Command>\``,
						);
					} else this.logger.warn(e, command);
					continue;
				}
				if (commandInstance instanceof SubCommand) continue;

				commandInstance.__filePath = file.path;
				commandInstance.props ??= client.options.commands?.defaults?.props ?? {};
				const isAvailableCommand = this.stablishCommandDefaults(commandInstance);
				if (isAvailableCommand) {
					commandInstance = isAvailableCommand;
					if (commandInstance.__autoload) {
						//@AutoLoad
						const options = await this.getFiles(dirname(file.path));
						for (const option of options) {
							if (file.path === option) {
								continue;
							}
							try {
								const relativePath = option.split(process.cwd()).slice(1).join(process.cwd());
								const fileSubCommands = this.onFile(result.find(x => x.path === option)!.file);
								if (!fileSubCommands) {
									this.logger.warn(
										`Command "${commandInstance.name}": no default export found in "${relativePath}", ignoring it as a SubCommand.`,
									);
									continue;
								}
								for (const fileSubCommand of fileSubCommands) {
									const subCommand = this.onSubCommand(fileSubCommand as HandleableSubCommand);
									if (subCommand instanceof SubCommand) {
										subCommand.__filePath = option;
										commandInstance.options!.push(subCommand);
									} else {
										this.logger.warn(
											`Command "${commandInstance.name}": expected a SubCommand from "${relativePath}", got (${subCommand}); ignoring it.`,
											subCommand,
										);
									}
								}
							} catch {
								//pass
							}
						}
					}
					for (const option of commandInstance.options ?? []) {
						if (option instanceof SubCommand) this.stablishSubCommandDefaults(commandInstance, option);
					}
				}
				this.stablishContextCommandDefaults(commandInstance);
				this.parseLocales(commandInstance);
				const wrapped = options.transform?.(commandInstance) ?? commandInstance;
				if (!wrapped) continue;
				if (wrapped !== commandInstance) {
					commandInstance = wrapped;
					commandInstance.__filePath ??= file.path;
					commandInstance.props ??= client.options.commands?.defaults?.props ?? {};
					const wrappedCommand = this.stablishCommandDefaults(commandInstance);
					if (wrappedCommand) {
						commandInstance = wrappedCommand;
						for (const option of commandInstance.options ?? []) {
							if (option instanceof SubCommand) this.stablishSubCommandDefaults(commandInstance, option);
						}
					}
					this.stablishContextCommandDefaults(commandInstance);
					this.parseLocales(commandInstance);
				}
				if (commandInstance instanceof Command) this.checkSubCommandsLimit(commandInstance);
				if ('handler' in commandInstance && commandInstance.handler) {
					this.entryPoint = commandInstance as EntryPointCommand;
				} else this.values.push(commandInstance as Command);
			}
		}

		return this.values;
	}

	parseLocales(command: InstanceType<HandleableCommand>) {
		this.parseGlobalLocales(command);
		if (command instanceof ContextMenuCommand) {
			this.parseContextMenuLocales(command);
			return command;
		}

		if (command instanceof Command) {
			this.parseCommandLocales(command);
			for (const option of command.options ?? []) {
				if (option instanceof SubCommand) {
					this.parseSubCommandLocales(option);
					continue;
				}
				this.parseCommandOptionLocales(option, command.name);
			}
		}
		if (command instanceof SubCommand) {
			this.parseSubCommandLocales(command);
		}
		return command;
	}

	protected getLocales(locale: string) {
		const locales = [...(this.client.langs.aliases.find(x => x[0] === locale)?.[1] ?? [])];
		if (Object.values<string>(Locale).includes(locale) && !locales.includes(locale as LocaleString)) {
			locales.push(locale as LocaleString);
		}
		return locales;
	}

	protected getLocaleKey(locale: string, key: string, context: string) {
		const value = this.client.langs.getKey(locale, key);
		if (typeof value === 'undefined') {
			this.logger.warn(`Locale key "${key}" resolved to nothing for ${context} in locale "${locale}".`);
		}
		return value;
	}

	parseGlobalLocales(command: InstanceType<HandleableCommand>) {
		if (command.__t) {
			command.name_localizations ??= {};
			command.description_localizations ??= {};
			for (const locale of Object.keys(this.client.langs.values)) {
				const locales = this.getLocales(locale);

				if (command.__t.name) {
					const valueName = this.getLocaleKey(locale, command.__t.name, `command "${command.name}" name`);
					if (valueName) for (const i of locales) command.name_localizations[i] = valueName;
				}

				if (command.__t.description) {
					const valueKey = this.getLocaleKey(locale, command.__t.description, `command "${command.name}" description`);
					if (valueKey) for (const i of locales) command.description_localizations[i] = valueKey;
				}
			}
		}
	}

	parseCommandOptionLocales(option: CommandOption, commandName = 'unknown') {
		option.name_localizations ??= {};
		option.description_localizations ??= {};
		for (const locale of Object.keys(this.client.langs.values)) {
			const locales = this.getLocales(locale);

			if (option.locales?.name) {
				const valueName = this.getLocaleKey(
					locale,
					option.locales.name,
					`command "${commandName}" option "${option.name}" name`,
				);
				if (valueName) for (const i of locales) option.name_localizations[i] = valueName;
			}

			if (option.locales?.description) {
				const valueKey = this.getLocaleKey(
					locale,
					option.locales.description,
					`command "${commandName}" option "${option.name}" description`,
				);
				if (valueKey) for (const i of locales) option.description_localizations[i] = valueKey;
			}

			if ('choices' in option && option.choices?.length) {
				for (const c of option.choices) {
					c.name_localizations ??= {};
					if (!c.locales) continue;
					const valueKey = this.getLocaleKey(
						locale,
						c.locales,
						`command "${commandName}" option "${option.name}" choice "${c.name}"`,
					);
					if (valueKey) for (const i of locales) c.name_localizations[i] = valueKey;
				}
			}
		}
	}

	parseCommandLocales(command: Command) {
		command.groups ??= {};
		for (const locale of Object.keys(this.client.langs.values)) {
			const locales = this.getLocales(locale);
			for (const group in command.__tGroups) {
				command.groups[group] ??= {
					defaultDescription: command.__tGroups[group].defaultDescription,
					description: [],
					name: [],
				};

				if (command.__tGroups[group].name) {
					const valueName = this.getLocaleKey(
						locale,
						command.__tGroups[group].name!,
						`command "${command.name}" group "${group}" name`,
					);
					if (valueName) for (const i of locales) command.groups[group].name!.push([i, valueName]);
				}

				if (command.__tGroups[group].description) {
					const valueKey = this.getLocaleKey(
						locale,
						command.__tGroups[group].description!,
						`command "${command.name}" group "${group}" description`,
					);
					if (valueKey) for (const i of locales) command.groups[group].description!.push([i, valueKey]);
				}
			}
		}
	}

	parseContextMenuLocales(command: ContextMenuCommand) {
		return command;
	}

	parseSubCommandLocales(command: SubCommand) {
		this.parseGlobalLocales(command);
		for (const i of command.options ?? []) {
			this.parseCommandOptionLocales(i, command.name);
		}
		return command;
	}

	stablishContextCommandDefaults(commandInstance: InstanceType<HandleableCommand>): ContextMenuCommand | false {
		if (!(commandInstance instanceof ContextMenuCommand)) return false;
		commandInstance.onBeforeMiddlewares ??= this.client.options.commands?.defaults?.onBeforeMiddlewares;

		commandInstance.onAfterRun ??= this.client.options.commands?.defaults?.onAfterRun;

		commandInstance.onBotPermissionsFail ??= this.client.options.commands?.defaults?.onBotPermissionsFail;

		commandInstance.onInternalError ??= this.client.options.commands?.defaults?.onInternalError;

		commandInstance.onMiddlewaresError ??= this.client.options.commands?.defaults?.onMiddlewaresError;

		commandInstance.onRunError ??= this.client.options.commands?.defaults?.onRunError;
		return commandInstance;
	}

	stablishCommandDefaults(
		commandInstance: InstanceType<HandleableCommand>,
	): OmitInsert<Command, 'options', { options: NonNullable<Command['options']> }> | false {
		if (!(commandInstance instanceof Command)) return false;
		commandInstance.onBeforeMiddlewares ??= this.client.options.commands?.defaults?.onBeforeMiddlewares;
		commandInstance.onBeforeOptions ??= this.client.options.commands?.defaults?.onBeforeOptions;
		commandInstance.onAfterRun ??= this.client.options.commands?.defaults?.onAfterRun;
		commandInstance.onBotPermissionsFail ??= this.client.options.commands?.defaults?.onBotPermissionsFail;
		commandInstance.onInternalError ??= this.client.options.commands?.defaults?.onInternalError;
		commandInstance.onMiddlewaresError ??= this.client.options.commands?.defaults?.onMiddlewaresError;
		commandInstance.onOptionsError ??= this.client.options.commands?.defaults?.onOptionsError;
		commandInstance.onPermissionsFail ??= this.client.options.commands?.defaults?.onPermissionsFail;
		commandInstance.onRunError ??= this.client.options.commands?.defaults?.onRunError;
		commandInstance.options ??= [];
		return commandInstance as any;
	}

	stablishSubCommandDefaults(commandInstance: Command, option: SubCommand): SubCommand {
		option.middlewares = [...new Set([...commandInstance.middlewares, ...option.middlewares])];
		option.onBeforeMiddlewares =
			option.onBeforeMiddlewares?.bind(option) ??
			commandInstance.onBeforeMiddlewares?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onBeforeMiddlewares;
		option.onBeforeOptions =
			option.onBeforeOptions?.bind(option) ??
			commandInstance.onBeforeOptions?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onBeforeOptions;
		option.onMiddlewaresError =
			option.onMiddlewaresError?.bind(option) ??
			commandInstance.onMiddlewaresError?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onMiddlewaresError;
		option.onRunError =
			option.onRunError?.bind(option) ??
			commandInstance.onRunError?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onRunError;
		option.onOptionsError =
			option.onOptionsError?.bind(option) ??
			commandInstance.onOptionsError?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onOptionsError;
		option.onInternalError =
			option.onInternalError?.bind(option) ??
			commandInstance.onInternalError?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onInternalError;
		option.onAfterRun =
			option.onAfterRun?.bind(option) ??
			commandInstance.onAfterRun?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onAfterRun;
		option.onBotPermissionsFail =
			option.onBotPermissionsFail?.bind(option) ??
			commandInstance.onBotPermissionsFail?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onBotPermissionsFail;
		option.onPermissionsFail =
			option.onPermissionsFail?.bind(option) ??
			commandInstance.onPermissionsFail?.bind(commandInstance) ??
			this.client.options.commands?.defaults?.onPermissionsFail;
		option.botPermissions = PermissionsBitField.resolve([
			option.botPermissions ?? PermissionsBitField.None,
			commandInstance.botPermissions ?? PermissionsBitField.None,
		]);
		option.defaultMemberPermissions ??= PermissionsBitField.resolve([
			option.defaultMemberPermissions ?? PermissionsBitField.None,
			commandInstance.defaultMemberPermissions ?? PermissionsBitField.None,
		]);
		option.contexts ??= commandInstance.contexts;
		option.integrationTypes ??= commandInstance.integrationTypes;
		option.props ??= commandInstance.props;
		return option;
	}

	onFile(file: FileLoaded): HandleableCommand[] | undefined {
		return file.default ? [file.default] : undefined;
	}

	onCommand(file: SeteableCommand, create?: CommandLoadCreator): HandleableCommandInstance | false {
		return typeof file === 'function' ? (create?.(file, () => new file()) ?? new file()) : file;
	}

	onSubCommand(file: HandleableSubCommand): SubCommand | false {
		return new file();
	}
}

export type FileLoaded<T = null> = {
	default?: NulleableCoalising<T, HandleableCommand>;
} & Record<string, NulleableCoalising<T, HandleableCommand>>;

export type HandleableCommand = new () => Command | SubCommand | ContextMenuCommand | EntryPointCommand;
export type SettableCommand = new () => Exclude<InstanceType<HandleableCommand>, SubCommand>;
export type HandleableCommandInstance = Command | SubCommand | ContextMenuCommand | EntryPointCommand;
export type SeteableCommand = HandleableCommand | HandleableCommandInstance;
export type HandleableSubCommand = new () => SubCommand;
export type CommandLoadCreator = <T extends HandleableCommand>(
	constructor: T,
	next: () => InstanceType<T>,
) => InstanceType<T>;
export type CommandLoadTransformer = (command: HandleableCommandInstance) => HandleableCommandInstance | false | void;
export interface CommandLoadOptions {
	create?: CommandLoadCreator;
	transform?: CommandLoadTransformer;
}
