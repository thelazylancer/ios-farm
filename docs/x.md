# X account configuration

The `local.x` plugin ships without a real account, persona or account-specific prompts. The presets in `src/x/config.ts` are generic starting points, not a copy of a configured account.

## Bind first, configure later

1. Follow [the setup guide](getting-started.md) and apply the PostgreSQL migrations. If using `WDA_LAUNCH=installed-runner`, set `WDA_RUNNER_BUNDLE` to the identifier of your installed, signed runner.
2. Register a device and open its X settings. Enter the expected handle and save. A new binding starts paused. You may leave the persona blank; no model request is made to generate posts or replies without it.
3. When ready, edit the persona, post instructions, reply instructions and strategy in the device panel. Saving creates a new revision in `scheduler.x_config_versions`. The worker references that revision. Changing the binding invalidates jobs pinned to the previous account.
4. Keep provider credentials in your host environment. The database records environment variable names, not the credentials. Account verification and explicit enablement are separate from saving the form.

## What stays private

| Location | Contents |
| --- | --- |
| PostgreSQL | Account profiles, prompts, strategy revisions, queued content, execution history and action records |
| Host configuration | Device identifiers and binding metadata, verification records, local paths, credentials and signing configuration |
| Git | Application logic, migrations, generic presets, mock fixtures and documentation |

The X settings form no longer writes persona, prompts or strategy to `devices.json`. On existing installations, check the database-backed values in the panel before saving again. A successful save replaces the old device copy with device metadata. No files or database records are automatically imported from `persona/` or `prompts/`. Keep backups, device screenshots, accessibility trees and acceptance logs outside Git. Treat dashboard access as access to private account data.

## Inspect the current screen

Use a compatible `iph` build with full accessibility reads. Set `IPH_BIN` to the local executable and `IPH_UDID` to the connected device in your shell. With X already in the foreground and no other device operator active:

```sh
IPH_SCHEDULE=0 node --import tsx src/x/device/iph-run.ts dump '{"start":"current","source":"home"}'
```

`dump` sends no input. Read the observed page from `data.evidence.page`; the requested source is not proof of the page or the signed-in account. The CLI does not perform direct writes. A scheduled request being queued is not evidence of delivery. If a write outcome is uncertain, inspect the original execution instead of submitting it again.
