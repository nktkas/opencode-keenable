# opencode-keenable

An [OpenCode](https://opencode.ai) plugin that makes the built-in `websearch` and `webfetch` tools work through
[Keenable](https://keenable.ai).

## Installation

1. Add the plugin to [OpenCode](https://opencode.ai/docs) 2.4+:

   ```sh
   opencode plugin add github:nktkas/opencode-keenable
   ```

2. Choose Keenable for searches in `~/.config/opencode/opencode.jsonc`:

   ```jsonc
   {
     "websearch": { "provider": "keenable" }
   }
   ```

### API key (optional)

Without a [key](https://app.keenable.ai/console/api-keys), you share the
[limits](https://docs.keenable.ai/guides/keyless-access#keyless-limits) with everyone on your IP address.

```sh
opencode service set env KEENABLE_API_KEY <key>
opencode service restart
```

### Update

```sh
opencode plugin update github:nktkas/opencode-keenable
```

## Differences from Keenable's plugin and MCP server

Keenable has [its own plugin](https://docs.keenable.ai/integrations/opencode) and an
[MCP server](https://docs.keenable.ai/mcp-server). Both add their tools next to the built-in ones, so the model has to
choose between two ways to search and two ways to open a page. This plugin adds no tools: the built-in ones work through
Keenable.

|                | This plugin                | Keenable's plugin           | MCP server                   |
| -------------- | -------------------------- | --------------------------- | ---------------------------- |
| Tools          | `websearch` and `webfetch` | its own (`keenable_search`) | its own (`search_web_pages`) |
| Pages          | up to a day old            | saved copies by default     | saved copies by default      |
| Denying a site | rules for `webfetch`       | rules for `keenable_fetch`  | not possible                 |

## License

**opencode-keenable** is licensed under the [MIT License](LICENSE).

Copyright © 2026-present [nktkas](https://github.com/nktkas).
