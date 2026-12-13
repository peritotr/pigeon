<p align="center">
  <img src="site/assets/pigeon.svg" width="96" alt="Pigeon logo">
</p>

<h1 align="center">Pigeon</h1>

<p align="center">
  A free, open-source API client for REST, GraphQL, WebSocket and gRPC.<br>
  Desktop app, web app and CLI — local-first, no account, no cloud.
</p>

<p align="center">
  <a href="https://peritotr.github.io/pigeon/">Website</a> ·
  <a href="https://github.com/peritotr/pigeon/releases">Download</a> ·
  <a href="docs/README.tr.md">Türkçe kılavuz</a>
</p>

---

## Why Pigeon

- **Your data stays on your machine.** Collections live in a local database or in plain JSON files in a Git repository you choose. No sign-in, no telemetry, no sync servers.
- **One tool for every protocol.** HTTP/REST, GraphQL, WebSocket, Server-Sent Events, gRPC (all four call types, reflection or `.proto`) and gRPC-Web.
- **Comes from Postman? Keep your work.** Import Postman v2.0/v2.1 collections and environments, OpenAPI 3.x / Swagger 2.0 and cURL; export back to Postman.
- **Same engine in the app and in CI.** The `pigeon` CLI runs collections, tests, load tests and a mock server with exactly the code the app uses.

## Features

| | |
| --- | --- |
| **Requests** | Params, headers, raw / form / multipart / GraphQL bodies, cookies, redirects, timeouts, proxy |
| **Auth** | Bearer, Basic, Digest, API key, OAuth 2.0 (client credentials, authorization code + PKCE), AWS Signature v4 |
| **Variables** | Environments, globals, secrets in the OS keychain, `{{$guid}}`-style dynamic variables |
| **Scripts & tests** | No-code assertions, captures, Postman-style pre-request scripts in a sandbox (QuickJS/WebAssembly) |
| **Runner** | Collection runs with CSV/JSON data files, JUnit XML and HTML reports |
| **gRPC** | Unary, server/client/bidi streaming, interactive streams, server reflection, `.proto` import, gRPC-Web |
| **Load testing** | Virtual users, ramp-up, p50/p95/p99, pass/fail thresholds — in the app and in CI |
| **Mock server** | Serve saved example responses from a collection, on the desktop or with the CLI |
| **Team sharing** | Save a collection to a folder, one file per request, and share it with Git: reviews, branches, history |
| **Certificates** | Custom CAs and client certificates (mTLS) per host |

## Get it

- **Desktop** (macOS, Windows, Linux): download from [Releases](https://github.com/peritotr/pigeon/releases).
- **Web**: run it yourself with Docker:

  ```bash
  docker run --rm -p 127.0.0.1:8787:8787 ghcr.io/peritotr/pigeon-web   # http://localhost:8787
  ```

  Or build the image from this repository with `docker build -t pigeon-web .`

  The web version sends requests through a small proxy. Keep it on localhost or put authentication in front of it; see [docs/README.tr.md](docs/README.tr.md#web-docker) for `PROXY_TOKEN` and `PROXY_BLOCK_PRIVATE`.

- **CLI** (Node 20+):

  ```bash
  npm run build:cli
  node cli/dist/pigeon.mjs run collection.json -e staging.env.json --junit results.xml
  node cli/dist/pigeon.mjs load collection.json -r "Auth/Login" -u 20 --duration 60 --p95 500
  node cli/dist/pigeon.mjs mock collection.json --port 4000
  ```

  Secrets can come from `PIGEON_VAR_<name>` environment variables instead of the command line.

## Development

Requirements: Node 20+, Rust (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
npm install && npm --prefix server install
npm run dev:web        # web app on http://localhost:5173 (+ proxy on 3001)
npm run dev:desktop    # desktop app with hot reload
npm test               # unit tests (Vitest)
npm run test:e2e       # browser tests (Playwright)
cargo test --manifest-path src-tauri/Cargo.toml
```

| Folder | What it is |
| --- | --- |
| `src/` | React UI and the shared request/test/runner logic (`src/lib`) |
| `src/lib/platform/` | The adapter layer: the same UI talks to Tauri on the desktop and to the proxy on the web |
| `src-tauri/` | Desktop backend in Rust: HTTP engine, SQLite, keychain, gRPC, mock server |
| `server/` | Node proxy for the web version |
| `cli/` | The `pigeon` command-line tool |
| `site/` | The project website (GitHub Pages) |

The detailed guide (in Turkish) is in [docs/README.tr.md](docs/README.tr.md).

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). For security issues, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
