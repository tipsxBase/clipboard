# Official editor releases

Clipo builds and starts without either drawing editor. Cargo does not prepare, download or embed editor pages, scripts, fonts or archives. The host retains reviewed identities, SHA-256 pins for packages, receipts and CSP scripts, and the [Draw.io resource map](../src/plugins/drawio_index.rs). This 211 KiB map describes paths, MIME types and byte ranges. The released files contain no resource directory. Only a verified installed file supplies resource bytes.

## Prepare a local checkout

The repositories below are optional for normal desktop builds. For real-editor integration tests, keep the SDK and both editors next to Clipo.

| Repository | Responsibility |
| --- | --- |
| `clipboard` | Host permissions, storage, UI, release pins and resource map |
| `clipo-plugin-sdk` | Editor shell, scene codecs, release tooling, text example |
| `clipo-plugin-excalidraw` | `clipo.canvas` 1.4.0 local fixture and 1.4.1 update |
| `clipo-plugin-drawio` | `clipo.drawio` 1.1.0 local fixture and 1.1.1 update |
| `clipo-plugins` | Reviewed text entries, drawing releases and catalog generation |

Use Node.js 24.18, pnpm 9.14.4 and stable Rust. Start in the Clipo repository root. Use trusted source checkouts. Draw.io checks the SHA-256 of the upstream 32.8.8 WAR before extraction. To build it offline, place the verified archive at `../clipo-plugin-drawio/target/drawio/32.8.8.war` and make the pnpm and Cargo dependencies available locally.

```sh
(cd ../clipo-plugin-sdk && pnpm install --frozen-lockfile && pnpm test)
(cd ../clipo-plugin-excalidraw && pnpm install --frozen-lockfile && pnpm build && pnpm test)
(cd ../clipo-plugin-drawio && pnpm install --frozen-lockfile && pnpm build && pnpm test)
node scripts/prepare-views.mjs
node --test plugin-sdk/*.check.mjs
pnpm exec vitest run src/features/plugins src/features/workspace
cargo test --manifest-path src-tauri/Cargo.toml --lib plugins::
```

The legacy command `node scripts/prepare-views.mjs` performs a read-only check of both original releases in the sibling `dist/bundled/` directories and the host map. It does not copy any files. The application ignores old files under `src-tauri/plugin-releases/dist/`. The default test suites can run without either editor. Tests that require release files are skipped or marked ignored.

## CLPX local import

Use **Settings → Plugins → Plugin catalog → Import plugin package** for `.clpx`, legacy `.clipoview` and macOS text `.js`. Built-in pins work without a refresh. For a later signed editor, refresh the catalog on the target device first. Each editor build now emits `dist/<id>.clpx` and `dist/bundled/<id>.clpx` alongside its legacy outputs. The [package contract](../../plugin-sdk/README.md#clpx-local-package-contract) defines the ZIP layout. Never replace the current online file with a ZIP under its old name.

The [reader](../src/plugins/archive.rs) verifies directory bounds, file names, sizes, CRC and entry layout before installation. It reconstructs the reviewed payload from the manifest, entry and named files. Draw.io uses the trusted resource map to restore byte order for comparison. Installed files, grants and version selection use the existing representation. The archive checksum differs from the canonical payload checksum. Signed downloads check both digests independently.

## Release contract

Excalidraw supplies `clipo.canvas.clipoview`, `clipo.canvas.sha256`, `board.package` and `board.hash`. Draw.io supplies `clipo.drawio.clipoview`, `clipo.drawio.sha256`, `drawio.package`, `drawio.hash` and `drawio_index.rs`. Of these legacy outputs only the .clipoview files are user-importable. The others are release verification inputs. Keep the license inside the Draw.io payload.

Review the complete release and all metadata independently before changing the pins. The package checksum covers the full file. The installation record binds authorization to the existing template or page. The CSP hash covers the inline script. The Draw.io index is Rust source and has a separately pinned hash in the host test suite. No checksum supplied by a candidate grants a new identity.

## Online distribution

Use the [market procedure](https://github.com/tipsxBase/clipo-plugins/blob/main/CLPX.md) and [signed catalog](https://raw.githubusercontent.com/tipsxBase/clipo-plugins/main/registry/packages.json). Publish immutable `<id>-<version>.clpx` files and licenses on [view-packages](https://github.com/tipsxBase/clipo-plugins/tree/view-packages). Verify anonymous downloads before signing and publishing a strictly higher sequence on main. Keep legacy files for older clients.

The Ed25519 signature covers the UTF-8 bytes of `clipo-packages-v1\n<sequence>\n<payload>` with LF delimiters and no trailing newline. The payload is a compact JSON array encoded as a string. Pin the public key separately. Keep the dedicated private key in the macOS login Keychain. Do not export it, embed it in a build or expose it to CI. Key rotation needs coordinated verifier updates.

Check size and sha256 against the ZIP, contentSha256 against the reconstructed runtime, recordHash against the drawing installation record and scriptHash against the normalized inline script. New editor releases must preserve the approved identity, permissions, manifest contributions and resource layout. A new Draw.io resource map requires host review. Only a user action triggers network access. On failure, retain the verified catalog and reject unsigned network fallbacks.

The desktop stores signed history in `plugin-catalog.json` for rollback and same-version replacement checks. A signed editor install stores its proof in `release.json` beside its runtime. Later releases outside the built-in pins require that proof for offline use. Listing withdrawal does not revoke existing installations.

Run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib signed_market_end_to_end -- --ignored` with the original local editor fixtures to test the public catalog and all three archives in a temporary profile.

## Compatible updates

The catalog provides Excalidraw 1.4.1 and Draw.io 1.1.1. The [host pins](../src/plugins/package.rs) also accept original 1.4.0 and 1.1.0 files for manual import. No original release is downloaded for rollback.

The existing `package` receipt selects the version. Clipo checks the entire versioned `editor.clipoview` before opening it. A valid standalone installation works offline. A receipt alone, a damaged file or a different release at the selected path produces **Package required**. Download or import a verified file, then enable it again. A repair revokes an old grant before writing a replacement file. No version directory is selected automatically.

Save your drawings and disable the editor before switching. **Roll back to** requires a verified earlier file locally. Otherwise use **Import another version** with an existing official file. Enable again after either operation. Both version pairs share encrypted storage and scene formats. No drawing is rewritten on installation or rollback.

## Integration tests

Run `node build.mjs` in the sibling SDK checkout for the text fixture. With both original files in the sibling `dist/bundled/` directories and both compatible updates in `dist/`, run these commands from the host root. Including ignored tests downloads the public text sample and both published editors into temporary profiles.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib plugins:: -- --include-ignored --test-threads=1
cargo run --locked --manifest-path src-tauri/Cargo.toml --example workspace_board
```

The macOS fixture uses temporary grants and a temporary database. It verifies the standalone originals, an offline restart, edits with the newer versions, a local rollback with both versions present and rejection after removing access to all editor files. It checks PNG export and reopening, plus the revisions and ciphertext of three drawings on read-only restarts. UI tests simulate the native file picker.

See the [workspace design](../../design/clipo-plugin-workspace-p3.md) and [plugin development guide](../../plugin-sdk/README.md).
