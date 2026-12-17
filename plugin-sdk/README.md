# Clipo plugin SDK v1

## Text plugins

Use Node.js 24. Copy `archive.mjs`, `text.ts`, `example.ts`, `example.check.mjs` and `build.mjs` for local development, edit `example.ts` and `example.check.mjs`, run `node --test example.check.mjs` and then `node build.mjs`. Import the resulting `<id>.clpx` from Settings → Plugins → Plugin catalog → Import plugin package on macOS. Keep the JS output for source review and legacy clients. Only run the builder on your own trusted sources. The function is serialized alone. Do not capture module variables or import dependencies.

See the [developer guide](../website/docs/plugins.mdx) and [中文指南](../website/i18n/zh-CN/docusaurus-plugin-content-docs/current/plugins.mdx). The repository copy includes two additional registry scripts for maintainers.

## CLPX local package contract

A `.clpx` file is a ZIP32 archive. Run `unzip -t example.line-count.clpx` to check the compressed data and `unzip -l example.line-count.clpx` to inspect its files. Use the [SDK writer](archive.mjs) to create the archive. Simply renaming a JS file or an HTML page cannot convert it.

| Path | Contents |
| --- | --- |
| `manifest.json` | Required single-line UTF-8 JSON, up to 16 KiB. The existing ID, name, version, API version, permissions and optional contributions apply. |
| `main.js` | Text, standalone or collection scripts. A standalone function expression, without the legacy manifest comment. |
| `index.html` | Official drawing editors only. The entry page, without the legacy manifest comment. |
| `assets/` | Optional individual files for an official editor, addressed relative to its resource root. Draw.io includes the license and its frame here. |

Exactly one entry is required. Use ordinary nonempty files with Deflate, contiguous local records in central directory order, no directory entries, encryption, descriptors, extras or comments. Paths use ASCII letters, digits, space, underscore, comma, parentheses, dash, period and forward slash. Paths must be unique ignoring ASCII case, at most 512 bytes and relative. No empty components or components ending in a space or period. Compressed and unpacked sizes are each limited to 128 MiB, with at most 4,096 files. A script including its restored header must fit 256 KiB.

The SDK writes a fixed timestamp and stable asset order. The host checks CRCs and reconstructs existing runtime bytes in memory. Text uses the selectedText policy. Official views must still match a reviewed SHA-256, including every asset. ZIP metadata and CRC do not grant permissions. Installation starts disabled. The signed catalog distributes CLPX. Legacy JS and .clipoview files remain importable.

## Standalone workspace views

Node.js 24 builds third-party tools without installing dependencies. Use only trusted sources when running build scripts. On macOS, import the resulting file from **Settings → Plugins → Plugin catalog → Import plugin package**. Check the identity and permission under **Installed**, then enable it. Workspace views are currently local only. The online text submission flow cannot publish them.

```sh
node --test workspace.check.mjs
node build-checklist.mjs
unzip -t example.checklist.clpx
```

[checklist.ts](checklist.ts) implements **任务清单 1.1.0**. Enable it again after updating. Temporary 1.0.0 tasks cannot be migrated. Open the tool to create a default list or reopen the most recently modified one. Add a task with Return, check it, duplicate the list, then clear completed items in the copy. Reopen to verify both lists. The sample saves only the task array. Pending input is lost when you change lists or close the view.

### Build a new tool

Use [workspace.ts](workspace.ts) for the types and [workspace.mjs](workspace.mjs) for `packWorkspace(manifest, handler)`, which returns the archive bytes. Copy [build-checklist.mjs](build-checklist.mjs) and update the source import. Keep `archive.mjs` and `text.ts` beside these files. Replace the example identity, tests and handler. Pick a lowercase dotted ID outside `clipo.*` and increment the numeric version before installing changed code. Switching versions always requires approval again.

Choose exactly one combination and keep permissions in the order shown.

| `contributes.view.type` | `permissions` | Lifetime |
| --- | --- | --- |
| `standalone` | `["workspace.view"]` | In memory until closed, disabled or replaced |
| `collection` | `["workspace.view", "storage.private"]` | Encrypted local records managed by Clipo |

Omit `contributes.activity` to group the tool under Extensions, or provide a title up to 64 UTF-8 bytes and one of `panels-top-left`, `pencil-ruler`, `calendar` or `network`. A view has no clipboard, note, file, network or native UI capability. The host never evaluates third-party JavaScript in its own document.

The synchronous handler receives `{ state, action, values }`. On load, `action` is null and `values` is empty. State starts at null for a new record or temporary session. Existing records load their saved JSON. Each button or checkbox submits its key as `action` along with current input strings and the prior state. Return `{ state, blocks }`. Each call starts a new sandbox. Do not capture external variables, import runtime modules or return promises. Return input values in fields to preserve drafts across actions. The first button submits on Return.

### Collection storage

Clipo handles search, sorting, pagination, selection, creation, renaming, duplication and deletion. Your script receives only the selected state and event data. It cannot enumerate other records or choose their keys. Rendering never writes state. On an action the host reloads the saved state and checks the record revision and authorization before committing the validated result. Initialize defaults on every null input. Keep drafts out of `state`. A failed save leaves the prior result and form available. Reload on revision conflict before repeating the action.

Each ID and approved installed-content digest has a separate 20 MiB quota. Disabling or uninstalling preserves data. Reinstalling identical content and approving it again restores access. Other versions start in their own scope. Rolling back and enabling a previous version restores its scope.

### Host controls

| Block type | Required data |
| --- | --- |
| heading, text | text displayed literally, at most 8 KiB |
| field | key, label and value up to 2,048 UTF-16 code units |
| button | key and label |
| check | key, label and checked boolean |
| list | items array of up to 100 strings, each at most 1 KiB |

Keys must be unique across controls, start with an ASCII letter and contain only ASCII letters, digits, underscores and hyphens, up to 64 characters. Labels are non-empty and at most 1 KiB. Return 1–128 blocks, including up to 16 fields. State is limited to 64 KiB of JSON. Source with restored manifest, serialized input and response are each limited to 256 KiB. The worker has a 16 MiB JS heap and a 750 ms execution budget. Invalid frames and timeouts preserve the previous result for retry.

## Official drawing editors

The drawing SDK and editors live in the separate local repositories `clipo-plugin-sdk`, `clipo-plugin-excalidraw` and `clipo-plugin-drawio`. See the [build instructions and release contract](../src-tauri/plugin-releases/README.md). The SDK implements the shared page, legacy decoder, adapter types and release checks. The host retains storage, permissions, installation and local rollback. Normal Clipo builds do not need editor repositories or release files.

Run `pnpm test` inside each editor repository after building it. The host runs `node --test plugin-sdk/view.host.check.mjs` to verify its resource index and optional sibling fixtures. Use the original release in `dist/bundled/` and the compatible patch in `dist/` to test upgrades. Rollback requires a verified local original or a manual file import. Built-in pins support those versions offline. Compatible later updates require a signed market entry. Switching requires disabling the editor and granting access again. The text submission process below does not accept editor packages.

## Signed distribution

The [signed catalog](https://raw.githubusercontent.com/tipsxBase/clipo-plugins/main/registry/packages.json) covers text and drawing packages together. [WebCrypto](signed.ts) and the [desktop verifier](../src-tauri/src/plugins/signed.rs) pin the registry key independently. The signed fixture is a sequence 1 test vector. Never treat it as a fallback online source. See [online distribution](../src-tauri/plugin-releases/README.md#online-distribution) for the signing contract and isolated tests.

## Review

1. Fork the [market repository](https://github.com/tipsxBase/clipo-plugins) and follow the [submission guide](https://github.com/tipsxBase/clipo-plugins/blob/main/CONTRIBUTING.md). Submit only `plugins/<id>/manifest.json` and the UTF-8 JS file named by its `url`. Include source, reproducible build steps, license, permission rationale, tests, changes and a rollback plan. Never attach personal clipboard data.
2. Review namespace ownership and previous releases independently. Reject impersonation, conflicts, reused versions with changed contents, unclear licenses and obfuscated code. Require a higher three-part version and a fresh filename for updates.
3. Inspect the source and test synthetic input in isolation. Use a trusted checkout of the market repository with the previous registry intact. Run `node --test scripts/*.check.mjs` and `node scripts/generate.mjs`. Review the diff. Never run submission scripts on a maintainer machine.
4. Follow the [market verification and signing procedure](https://github.com/tipsxBase/clipo-plugins/blob/main/CLPX.md). Publish versioned archives and licenses, verify them anonymously, then sign and publish the index. The signature records market approval. Publisher ownership requires independent review. Withdrawal removes the listing on the next successful refresh and leaves installations intact.
5. The app's `website/static/plugins/` snapshot is maintained separately for offline use. Only for changes to that snapshot, run `node plugin-sdk/registry.mjs` and `node --test plugin-sdk/*.check.mjs` in the app repository. Keep the catalog validators in the app and the registry consistent.
