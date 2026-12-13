# Contributing to Pigeon

Thanks for helping! Issues and pull requests are welcome, in English or Turkish.

## Before you start

- **Bugs:** open an issue with steps to reproduce, what you expected and what happened. Say whether it is the desktop app, the web app or the CLI, and which OS.
- **Features:** open an issue first for anything larger than a small fix, so we can agree on the approach.

## Making a change

1. Fork the repository and create a branch.
2. Set up the project as described in the README (*Development*).
3. Keep the change focused and add tests for new logic:
   - pure logic in `src/lib` → Vitest (`npm test`)
   - user flows → Playwright (`npm run test:e2e`)
   - Rust → `cargo test --manifest-path src-tauri/Cargo.toml`
4. Before opening the pull request, run:

   ```bash
   npx tsc -b
   npm test
   cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
   ```

## Conventions

- The UI and all code comments are in English.
- Components and stores talk to the platform only through `src/lib/platform`, so a feature works on both the desktop and the web (or says clearly why not).
- No `unwrap()` / `expect()` in Rust production code; return errors instead.
- Never log or export secret values.

By contributing you agree that your contribution is licensed under the MIT License.
