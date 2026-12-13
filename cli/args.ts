import { MAX_DURATION_MS, MAX_VUS } from '../src/lib/loadTest';
import { MAX_ITERATIONS } from '../src/lib/runData';

/** Command-line options of `pigeon run`. */
export interface CliOptions {
  collection: string;
  environment?: string;
  /** --var name=value (repeatable). */
  vars: Array<[string, string]>;
  /** Run only this folder (name or "Parent/Child" path). */
  folder?: string;
  delayMs: number;
  bail: boolean;
  /** CSV/JSON data file: one iteration per row. */
  data?: string;
  /** Passes over the collection (default: data rows, else 1). */
  iterations?: number;
  /** --no-cookies turns the per-run cookie jar off. */
  cookies: boolean;
  /** load: the request to load-test ("Name" or "Folder/Name"). */
  request?: string;
  vus?: number;
  durationS?: number;
  rampUpS?: number;
  thinkMs?: number;
  /** load thresholds: p95 latency (ms) and failed share (percent). */
  p95?: number;
  maxErrorPct?: number;
  timeoutMs?: number;
  insecure: boolean;
  /** Extra CA certificate files (PEM), added to the system roots. */
  caFiles: string[];
  /** Client certificate for every HTTPS request (PEM). */
  cert?: string;
  key?: string;
  junit?: string;
  html?: string;
  json?: string;
  quiet: boolean;
  color: boolean;
}

export interface MockOptions {
  collection: string;
  port: number;
  host: string;
  folder?: string;
  quiet: boolean;
  color: boolean;
}

export class UsageError extends Error {}

export const USAGE = `Usage: pigeon run <collection.json | workspace folder> [options]
       pigeon load <collection.json> --request <name> [-u 10] [--duration 30] [--p95 500] [--max-errors 1]
       pigeon mock <collection.json> [--port 4000] [--host 127.0.0.1] [--folder <name>]

mock serves the saved example responses of a collection (method + path; {{var}} and :var
segments match anything). Pick an example with the x-mock-response-name or
x-mock-response-code request header.

Runs a collection exported from Pigeon (or any Postman v2.0/v2.1 collection) and exits
with 0 when every request passed, 1 when a test failed or a request errored, 2 on bad usage.

Options (run and load):
  -e, --environment <file>   Postman environment JSON or a flat {"name": "value"} object
      --var <name=value>     Set a variable (repeatable; wins over the environment file)
      --folder <name>        Run only this folder ("Parent/Child" for nested folders)
      --delay <ms>           Wait between requests (default 0)
  -d, --data <file>          CSV (with a header row) or JSON array; one iteration per row,
                             columns become variables that override the environment
  -n, --iterations <count>   Run the collection this many times (default: rows in --data, else 1)
      --bail                 Stop at the first failed request
      --no-cookies           Do not keep cookies between requests (kept by default)
      --timeout <ms>         Request timeout (default 30000)
  -k, --insecure             Do not verify TLS certificates
      --ca <file>            Trust this CA certificate (PEM) in addition to the system roots
      --cert <file>          Client certificate (PEM) for mutual TLS
      --key <file>           Private key (PEM, unencrypted) for --cert; omit if it is in the same file
      --junit <file>         Write a JUnit XML report
      --html <file>          Write an HTML report
      --json <file>          Write the raw results as JSON
  -q, --quiet                Only print the summary
      --no-color             Plain output
  -h, --help                 Show this help

Load test options (pigeon load):
  -r, --request <name>       Request to load-test ("Name" or "Folder/Name")
  -u, --vus <n>              Virtual users sending at the same time (default 10, max 100)
      --duration <s>         Test length in seconds (default 30, max 600)
      --ramp-up <s>          Start the users gradually over this time
      --think <ms>           Pause of each user between its requests
      --p95 <ms>             Fail (exit 1) when p95 latency is at or above this
      --max-errors <pct>     Fail when the failed share (4xx/5xx, errors, failed tests) reaches this

Variables can also come from PIGEON_VAR_<name> environment variables, which keeps secrets
out of command lines and files. Precedence: collection < environment file < PIGEON_VAR_* < --var.`;

function intOption(name: string, value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value)) throw new UsageError(`${name} expects a whole number`);
  return Number(value);
}

export function parseMockArgs(argv: string[], isTTY = false): MockOptions {
  const args = [...argv];
  const opts: MockOptions = { collection: '', port: 4000, host: '127.0.0.1', quiet: false, color: isTTY && !process.env.NO_COLOR };
  const positional: string[] = [];
  while (args.length) {
    const arg = args.shift() as string;
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = () => {
      const v = inline ?? args.shift();
      if (v === undefined || (inline === undefined && v.startsWith('-'))) throw new UsageError(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case '-p':
      case '--port': {
        const v = value();
        if (!/^\d+$/.test(v) || Number(v) > 65535) throw new UsageError('--port expects a number between 0 and 65535');
        opts.port = Number(v);
        break;
      }
      case '--host':
        opts.host = value();
        break;
      case '--folder':
        opts.folder = value();
        break;
      case '-q':
      case '--quiet':
        opts.quiet = true;
        break;
      case '--no-color':
        opts.color = false;
        break;
      default:
        if (arg.startsWith('-')) throw new UsageError(`Unknown option ${flag}`);
        positional.push(arg);
    }
  }
  if (positional.length !== 1) throw new UsageError(positional.length ? `Expected one collection file, got ${positional.length}` : 'Missing the collection file');
  opts.collection = positional[0];
  return opts;
}

export type Command = { command: 'run' | 'load'; options: CliOptions } | { command: 'mock'; options: MockOptions } | 'help';

export function parseCommand(argv: string[], isTTY = false): Command {
  if (!argv.length || argv.includes('-h') || argv.includes('--help')) return 'help';
  if (argv[0] === 'mock') return { command: 'mock', options: parseMockArgs(argv.slice(1), isTTY) };
  const run = parseArgs(argv, isTTY);
  return run === 'help' ? 'help' : { command: argv[0] === 'load' ? 'load' : 'run', options: run };
}

export function parseArgs(argv: string[], isTTY = false): CliOptions | 'help' {
  const args = [...argv];
  if (!args.length || args.includes('-h') || args.includes('--help')) return 'help';
  const command = args.shift();
  if (command !== 'run' && command !== 'load') throw new UsageError(`Unknown command "${command}". Use "run", "load" or "mock".`);
  const loadOnly = (flag: string) => {
    if (command !== 'load') throw new UsageError(`${flag} is only for "load"`);
  };

  const opts: CliOptions = { collection: '', vars: [], delayMs: 0, bail: false, cookies: true, insecure: false, caFiles: [], quiet: false, color: isTTY && !process.env.NO_COLOR };
  const positional: string[] = [];
  while (args.length) {
    const arg = args.shift() as string;
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = () => {
      const v = inline ?? args.shift();
      if (v === undefined || (inline === undefined && v.startsWith('-') && v !== '-')) throw new UsageError(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case '-e':
      case '--environment':
        opts.environment = value();
        break;
      case '--var': {
        const v = value();
        const i = v.indexOf('=');
        if (i <= 0) throw new UsageError(`--var expects name=value, got "${v}"`);
        opts.vars.push([v.slice(0, i).trim(), v.slice(i + 1)]);
        break;
      }
      case '--folder':
        opts.folder = value();
        break;
      case '--delay':
        opts.delayMs = intOption('--delay', value());
        break;
      case '-d':
      case '--data':
        opts.data = value();
        break;
      case '-n':
      case '--iterations':
        opts.iterations = intOption('--iterations', value());
        if (opts.iterations < 1 || opts.iterations > MAX_ITERATIONS) throw new UsageError(`--iterations must be between 1 and ${MAX_ITERATIONS}`);
        break;
      case '--timeout':
        opts.timeoutMs = intOption('--timeout', value());
        if (opts.timeoutMs === 0) throw new UsageError('--timeout must be greater than 0');
        break;
      case '--bail':
        opts.bail = true;
        break;
      case '--no-cookies':
        opts.cookies = false;
        break;
      case '-r':
      case '--request':
        loadOnly(flag);
        opts.request = value();
        break;
      case '-u':
      case '--vus':
        loadOnly(flag);
        opts.vus = intOption(flag, value());
        if (opts.vus < 1 || opts.vus > MAX_VUS) throw new UsageError(`--vus must be between 1 and ${MAX_VUS}`);
        break;
      case '--duration':
        loadOnly(flag);
        opts.durationS = intOption(flag, value());
        if (opts.durationS < 1 || opts.durationS * 1000 > MAX_DURATION_MS) throw new UsageError(`--duration must be between 1 and ${MAX_DURATION_MS / 1000} seconds`);
        break;
      case '--ramp-up':
        loadOnly(flag);
        opts.rampUpS = intOption(flag, value());
        break;
      case '--think':
        loadOnly(flag);
        opts.thinkMs = intOption(flag, value());
        break;
      case '--p95':
        loadOnly(flag);
        opts.p95 = intOption(flag, value());
        break;
      case '--max-errors':
        loadOnly(flag);
        opts.maxErrorPct = Number(value());
        if (!Number.isFinite(opts.maxErrorPct) || opts.maxErrorPct < 0) throw new UsageError('--max-errors expects a percentage, e.g. 1 or 0.5');
        break;
      case '-k':
      case '--insecure':
        opts.insecure = true;
        break;
      case '--ca':
        opts.caFiles.push(value());
        break;
      case '--cert':
        opts.cert = value();
        break;
      case '--key':
        opts.key = value();
        break;
      case '--junit':
        opts.junit = value();
        break;
      case '--html':
        opts.html = value();
        break;
      case '--json':
        opts.json = value();
        break;
      case '-q':
      case '--quiet':
        opts.quiet = true;
        break;
      case '--no-color':
        opts.color = false;
        break;
      case '--color':
        opts.color = true;
        break;
      default:
        if (arg.startsWith('-') && arg !== '-') throw new UsageError(`Unknown option ${flag}`);
        positional.push(arg);
    }
  }
  if (command === 'load' && (opts.data || opts.folder || opts.junit || opts.html)) throw new UsageError('load supports --json for results; --data, --folder, --junit and --html are for "run"');
  if (positional.length !== 1) throw new UsageError(positional.length ? `Expected one collection file, got ${positional.length}` : 'Missing the collection file');
  if (opts.key && !opts.cert) throw new UsageError('--key needs --cert');
  opts.collection = positional[0];
  return opts;
}

/** PIGEON_VAR_<name>=value pairs from the process environment. */
export function varsFromEnv(env: NodeJS.ProcessEnv): Array<[string, string]> {
  const prefix = 'PIGEON_VAR_';
  return Object.entries(env)
    .filter((e): e is [string, string] => e[0].startsWith(prefix) && e[0].length > prefix.length && typeof e[1] === 'string')
    .map(([k, v]) => [k.slice(prefix.length), v]);
}
