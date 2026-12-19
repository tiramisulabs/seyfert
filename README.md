<div align="center">
  <img src="./assets/icon.png" alt="Seyfert" width="200" />

# Seyfert

A TypeScript framework for building Discord bots.

[![License](https://img.shields.io/npm/l/seyfert?style=flat-square&color=white)](./LICENSE)
[![Version](https://img.shields.io/npm/v/seyfert?color=%23ff0000&logo=npm&style=flat-square)](https://www.npmjs.com/package/seyfert)
[![Discord](https://img.shields.io/discord/1003825077969764412?color=%23406da2&label=support&logo=discord&style=flat-square)](https://discord.com/invite/XNw2RZFzaP)

</div>

Seyfert brings Discord's API and gateway together with typed commands, interaction handlers, and plugins. Written in TypeScript for Node.js and Bun, it provides the tools to organize a bot while keeping the underlying Discord types and REST routes accessible.

<p align="center">
  <img src="./assets/readme/discord-echo.webp" alt="An echo command's source beside Discord: typing /echo shows the description and option hint declared in the file, and the bot replies with the message" width="100%" />
</p>

## What it offers

- **Typed commands:** Application and prefix commands with option inference, choices, subcommands, and autocomplete. Contexts give handlers access to resolved options and the appropriate response methods.
- **Middleware and localization:** Share checks and preparation across commands, pass metadata to handlers, and translate command definitions and responses.
- **Interactions and builders:** Handle components and modals through dedicated contexts. Build responses with embeds, buttons, select menus, and layout components.
- **Discord resources:** Work with transformed structures and resource methods, or use the REST client directly when you need access to a route.
- **Gateway and cache:** Handle gateway and custom events, distribute connections across shards and workers, and choose which resources to cache with configurable adapters. With the worker manager, `manager.hotReload()` restarts workers one at a time with freshly loaded code. Like resharding, the handoff can lose or duplicate gateway events; it does not transfer application state.
- **Plugins:** Package reusable commands, events, middleware, and client extensions with lifecycle hooks for setup and cleanup.

Options are typed from their declaration: a required option is a `string` in the handler, and making it optional adds `undefined` to its type.

<p align="center">
  <img src="./assets/readme/option-inference.webp" alt="In the editor, hovering ctx.options.message shows string; after changing required to false, the hover shows string | undefined" width="100%" />
</p>

## Compile a standalone bot

With Seyfert installed and Bun 1.5+, run this from the bot's project directory.

```sh
bun seyfert compile ./src/index.ts --outfile bot
./bot
```

Keep `new Client()` and your existing `seyfert.config.*`. The wrapper reads `locations.base` and the configured commands, components, events and languages, then passes a temporary module with lazy imports and your flags to Bun. The executable includes the config and handlers, including nested `@AutoLoad()` subcommands. Rebuild to pick up changes.
- On Bun 1.5+, omit the entry file only if Bun can find it, for example via `"module": "./src/index.ts"` in `package.json`. To use `bun compile ./src/index.ts --outfile bot`, optionally add `"compile": "seyfert compile"` to your package scripts.
- Bun 1.5 uses experimental AOT by default. Run `bun seyfert compile ./src/index.ts --no-aot --outfile bot` for the regular executable. On Bun 1.4, use `bun seyfert build --compile ./src/index.ts --outfile bot`.
- The config runs during the build to discover files and again at startup to read runtime settings. Keep the locations stable and read the token from the runtime environment, for example `token: process.env.BOT_TOKEN ?? ''`. To let the AOT executable read `.env` from its working directory, run `bun seyfert compile ./src/index.ts --compile-autoload-dotenv --outfile bot`. Avoid inlining secrets at build time.

### Using a build API

If you already use `Bun.build` or esbuild, add `seyfertBuildPlugin()` to your plugins and keep `seyfert` bundled.

```ts
import { seyfertBuildPlugin } from 'seyfert';

await Bun.build({
	entrypoints: ['./src/index.ts'],
	compile: { outfile: './bot' },
	plugins: [seyfertBuildPlugin()],
});
```

Custom handler filters can also select `.mts`, `.cts`, `.mjs`, `.cjs`, `.tsx` and `.jsx` files from the configured directories. The default filters still load `.ts` and `.js` plus `.json` for languages.

For custom `getRC` implementations that bypass config discovery, pass lazy imports through the client's `modules` option, for example `modules: { commands: import.meta.glob('./commands/**/*.ts') }` on Bun 1.5+. Explicit directory arguments take priority over bundled modules. Individual reloads of bundled handlers throw `RELOAD_NOT_SUPPORTED`.

## Documentation and community

Explore the [documentation](https://seyfert.dev/guide) for guides and API usage, or join the [Discord server](https://discord.com/invite/XNw2RZFzaP) for questions and community support.

Contributions are welcome.

<a href="https://www.star-history.com/?repos=tiramisulabs%2Fseyfert&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=tiramisulabs/seyfert&type=date&theme=dark&legend=top-left&sealed_token=UNrJ9iHEmmnlVRygDYxO2q0eWbqNUrt2kUF-SYwj3laAXxzq7eXDFXQzWAZc8uovRAdLFcDUjWqz7gpb1Nf8J0I9JzVfcsnjT4rBcMPO46-6t4msr0kZwwxDgbhwcK07h4U_-i1Q80fEaA-V9gc27ZHUf646ucLdm8QeOT0AIshgiALFD7C5HUjY1do7" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=tiramisulabs/seyfert&type=date&legend=top-left&sealed_token=UNrJ9iHEmmnlVRygDYxO2q0eWbqNUrt2kUF-SYwj3laAXxzq7eXDFXQzWAZc8uovRAdLFcDUjWqz7gpb1Nf8J0I9JzVfcsnjT4rBcMPO46-6t4msr0kZwwxDgbhwcK07h4U_-i1Q80fEaA-V9gc27ZHUf646ucLdm8QeOT0AIshgiALFD7C5HUjY1do7" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=tiramisulabs/seyfert&type=date&legend=top-left&sealed_token=UNrJ9iHEmmnlVRygDYxO2q0eWbqNUrt2kUF-SYwj3laAXxzq7eXDFXQzWAZc8uovRAdLFcDUjWqz7gpb1Nf8J0I9JzVfcsnjT4rBcMPO46-6t4msr0kZwwxDgbhwcK07h4U_-i1Q80fEaA-V9gc27ZHUf646ucLdm8QeOT0AIshgiALFD7C5HUjY1do7" />
 </picture>
</a>
