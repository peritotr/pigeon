import { HTTP_METHODS, type HttpMethod, type KeyValueRow } from '../types/http';
import type { FormField, RequestDefinition } from '../types/workspace';
import type { PreparedRequest } from './requestBuilder';
import { defaultAuth, emptyFormField } from './requestModel';
import { emptyRow, newRowId, parseParamsFromUrl, splitUrl } from './urlParams';

export class CurlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CurlParseError';
  }
}

export interface ParsedCurl {
  request: RequestDefinition;
  /** For the live preview strip. */
  summary: { method: HttpMethod; url: string; headerCount: number; bodyType: 'JSON Body' | 'Text Body' | 'Form Body' | 'Multipart Body' | null };
}

// ---------- shell tokenizer (bash rules used by DevTools "Copy as cURL") ----------

function ansiC(s: string, i: number): [string, number] {
  // $'…' — returns [decoded, index after closing quote]
  let out = '';
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "'") return [out, j + 1];
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = s[++j];
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '?': '?', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', '0': '\0' };
    if (n === 'x') {
      const hex = /^[0-9a-fA-F]{1,2}/.exec(s.slice(j + 1))?.[0] ?? '';
      out += String.fromCharCode(parseInt(hex || '0', 16));
      j += hex.length;
    } else if (n === 'u' || n === 'U') {
      const hex = new RegExp(`^[0-9a-fA-F]{1,${n === 'u' ? 4 : 8}}`).exec(s.slice(j + 1))?.[0] ?? '';
      out += String.fromCodePoint(parseInt(hex || '0', 16));
      j += hex.length;
    } else if (n !== undefined && n in simple) {
      out += simple[n];
    } else if (n !== undefined) {
      out += `\\${n}`;
    }
  }
  throw new CurlParseError("Unterminated $' quote");
}

export function tokenizeShell(input: string): string[] {
  // Line continuations: "\<newline>" (bash) and "^<newline>" is not supported (cmd.exe).
  const s = input.replace(/\\\r?\n/g, ' ');
  const tokens: string[] = [];
  let cur = '';
  let inToken = false;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      if (inToken) tokens.push(cur);
      cur = '';
      inToken = false;
      i++;
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw new CurlParseError("Unterminated ' quote");
      cur += s.slice(i + 1, end);
      inToken = true;
      i = end + 1;
    } else if (c === '$' && s[i + 1] === "'") {
      const [decoded, next] = ansiC(s, i + 2);
      cur += decoded;
      inToken = true;
      i = next;
    } else if (c === '"') {
      let j = i + 1;
      let out = '';
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === '\\' && j + 1 < s.length && '"\\$`\n'.includes(s[j + 1])) {
          out += s[j + 1] === '\n' ? '' : s[j + 1];
          j++;
        } else out += s[j];
      }
      if (j >= s.length) throw new CurlParseError('Unterminated " quote');
      cur += out;
      inToken = true;
      i = j + 1;
    } else if (c === '\\' && i + 1 < s.length) {
      cur += s[i + 1];
      inToken = true;
      i += 2;
    } else {
      cur += c;
      inToken = true;
      i++;
    }
  }
  if (inToken) tokens.push(cur);
  return tokens;
}

// ---------- curl option parsing ----------

const WITH_ARG = new Map<string, string>([
  ['X', 'request'], ['H', 'header'], ['d', 'data'], ['u', 'user'], ['b', 'cookie'], ['A', 'user-agent'],
  ['e', 'referer'], ['F', 'form'], ['o', 'output'], ['m', 'max-time'], ['x', 'proxy'], ['w', 'write-out'],
  ['T', 'upload-file'], ['E', 'cert'], ['K', 'config'], ['c', 'cookie-jar'], ['r', 'range'], ['U', 'proxy-user'],
]);
const LONG_WITH_ARG = new Set([
  'request', 'header', 'data', 'data-raw', 'data-binary', 'data-ascii', 'data-urlencode', 'json', 'user', 'cookie',
  'user-agent', 'referer', 'url', 'form', 'form-string', 'output', 'max-time', 'connect-timeout', 'proxy', 'retry',
  'write-out', 'upload-file', 'cert', 'key', 'cacert', 'capath', 'resolve', 'interface', 'limit-rate', 'max-redirs',
  'config', 'cookie-jar', 'range', 'proxy-user', 'oauth2-bearer', 'retry-delay', 'retry-max-time', 'dns-servers',
  'connect-to', 'local-port', 'unix-socket', 'abstract-unix-socket', 'aws-sigv4', 'cert-type', 'key-type', 'ciphers',
  'expect100-timeout', 'keepalive-time', 'happy-eyeballs-timeout-ms', 'trace', 'trace-ascii', 'stderr', 'variable',
]);
const SHORT_FLAGS = new Map<string, string>([
  ['G', 'get'], ['I', 'head'], ['L', 'location'], ['k', 'insecure'], ['s', 'silent'], ['S', 'show-error'],
  ['v', 'verbose'], ['i', 'include'], ['f', 'fail'], ['N', 'no-buffer'], ['g', 'globoff'], ['4', 'ipv4'],
  ['6', 'ipv6'], ['#', 'progress-bar'], ['O', 'remote-name'], ['J', 'remote-header-name'], ['q', 'disable'],
]);

interface Opt {
  name: string;
  value?: string;
}

function readOptions(tokens: string[]): { opts: Opt[]; positionals: string[] } {
  const opts: Opt[] = [];
  const positionals: string[] = [];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    const next = () => {
      if (i + 1 >= tokens.length) throw new CurlParseError(`Option ${t} is missing a value`);
      return tokens[++i];
    };
    if (t === '--') {
      positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = (eq > 0 ? t.slice(2, eq) : t.slice(2)).toLowerCase();
      if (LONG_WITH_ARG.has(name)) opts.push({ name, value: eq > 0 ? t.slice(eq + 1) : next() });
      else opts.push({ name });
    } else if (t.startsWith('-') && t.length > 1) {
      // Combined short flags: "-sSL", "-XPOST", "-HAccept:x".
      for (let j = 1; j < t.length; j++) {
        const ch = t[j];
        const long = WITH_ARG.get(ch);
        if (long) {
          const rest = t.slice(j + 1);
          opts.push({ name: long, value: rest !== '' ? rest : next() });
          break;
        }
        opts.push({ name: SHORT_FLAGS.get(ch) ?? `-${ch}` });
      }
    } else {
      positionals.push(t);
    }
  }
  return { opts, positionals };
}

function encodeDataUrlencode(v: string): string {
  const eq = v.indexOf('=');
  if (eq < 0) return encodeURIComponent(v);
  const name = v.slice(0, eq);
  return name === '' ? encodeURIComponent(v.slice(1)) : `${name}=${encodeURIComponent(v.slice(eq + 1))}`;
}

function row(key: string, value: string): KeyValueRow {
  return { id: newRowId(), key, value, enabled: true };
}

export function parseCurl(input: string): ParsedCurl {
  const tokens = tokenizeShell(input.trim());
  if (tokens.length === 0 || !/^curl(\.exe)?$/i.test(tokens[0].split(/[\\/]/).pop() ?? '')) {
    throw new CurlParseError('Command must start with curl');
  }
  const { opts, positionals } = readOptions(tokens);

  let method: string | null = null;
  let url: string | null = null;
  const headers: Array<[string, string]> = [];
  const data: string[] = [];
  const form: FormField[] = [];
  let json = false;
  let get = false;
  let head = false;
  let insecure = false;
  const auth = defaultAuth();

  for (const o of opts) {
    const v = o.value ?? '';
    switch (o.name) {
      case 'request':
        method = v.toUpperCase();
        break;
      case 'url':
        url ??= v;
        break;
      case 'header': {
        const semi = /^([^:;]+);$/.exec(v.trim()); // "Name;" → empty header
        if (semi) {
          headers.push([semi[1].trim(), '']);
          break;
        }
        const colon = v.indexOf(':');
        if (colon <= 0 || v.slice(0, colon).trim() === '') throw new CurlParseError(`Malformed header: ${v}`);
        const value = v.slice(colon + 1).trim();
        if (value !== '') headers.push([v.slice(0, colon).trim(), value]); // "Name:" removes a header in curl
        break;
      }
      case 'data':
      case 'data-ascii':
      case 'data-binary':
        if (v.startsWith('@')) throw new CurlParseError('File references (@file) are not supported');
        data.push(v);
        break;
      case 'data-raw':
        data.push(v);
        break;
      case 'data-urlencode':
        data.push(encodeDataUrlencode(v));
        break;
      case 'json':
        if (v.startsWith('@')) throw new CurlParseError('File references (@file) are not supported');
        data.push(v);
        json = true;
        break;
      case 'user': {
        const colon = v.indexOf(':');
        auth.type = 'basic';
        auth.username = colon >= 0 ? v.slice(0, colon) : v;
        auth.password = colon >= 0 ? v.slice(colon + 1) : '';
        break;
      }
      case 'oauth2-bearer':
        auth.type = 'bearer';
        auth.token = v;
        break;
      case 'cookie':
        if (v.includes('=')) headers.push(['Cookie', v]);
        break;
      case 'user-agent':
        headers.push(['User-Agent', v]);
        break;
      case 'referer':
        headers.push(['Referer', v]);
        break;
      case 'form':
      case 'form-string': {
        const eq = v.indexOf('=');
        if (eq <= 0) throw new CurlParseError(`Malformed form field: ${v}`);
        const key = v.slice(0, eq);
        const raw = v.slice(eq + 1);
        if (o.name === 'form' && (raw.startsWith('@') || raw.startsWith('<'))) {
          // name=@path[;type=mime][;filename=name] — read from disk when sent (desktop).
          const [pathPart, ...attrs] = raw.slice(1).split(';');
          const attr = (n: string) => attrs.find((a) => a.trim().startsWith(`${n}=`))?.split('=').slice(1).join('=').replace(/^"|"$/g, '');
          const filePath = pathPart.replace(/^"|"$/g, '');
          form.push({
            ...emptyFormField(),
            key,
            type: 'file',
            filePath,
            fileName: attr('filename') ?? filePath.split(/[\\/]/).pop() ?? 'file',
            ...(attr('type') ? { contentType: attr('type') } : {}),
          });
        } else {
          form.push({ ...emptyFormField(), key, value: o.name === 'form' ? raw.split(';type=')[0] : raw });
        }
        break;
      }
      case 'upload-file':
        throw new CurlParseError('File uploads (-T) are not supported');
      case 'get':
        get = true;
        break;
      case 'head':
        head = true;
        break;
      case 'insecure':
        insecure = true;
        break;
      default:
        break; // ignored: --compressed, -s, -L, --http2, -o …
    }
  }

  url ??= positionals[0] ?? null;
  if (!url) throw new CurlParseError('No URL found in command');

  const finalMethod = method ?? (head ? 'HEAD' : (data.length || form.length) && !get ? 'POST' : 'GET');
  if (!HTTP_METHODS.includes(finalMethod as HttpMethod)) throw new CurlParseError(`Unsupported method: ${finalMethod}`);

  let body = data.join('&');
  if (get && data.length) {
    const { base, query, hash } = splitUrl(url);
    url = `${base}?${query ? `${query}&` : ''}${body}${hash}`;
    body = '';
  }

  const hasHeader = (name: string) => headers.some(([k]) => k.toLowerCase() === name);
  if (json) {
    if (!hasHeader('content-type')) headers.push(['Content-Type', 'application/json']);
    if (!hasHeader('accept')) headers.push(['Accept', 'application/json']);
  }
  const contentType = headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  let bodyMode: RequestDefinition['bodyMode'] = 'none';
  let bodyType: ParsedCurl['summary']['bodyType'] = null;
  if (form.length) {
    bodyMode = 'form';
    bodyType = 'Multipart Body';
    // curl sets multipart/form-data itself.
    for (let i = headers.length - 1; i >= 0; i--) if (headers[i][0].toLowerCase() === 'content-type' && /multipart/i.test(headers[i][1])) headers.splice(i, 1);
  } else if (body !== '') {
    const looksJson = (() => {
      try {
        JSON.parse(body);
        return /^\s*[[{]/.test(body);
      } catch {
        return false;
      }
    })();
    if (/json/i.test(contentType) || (!contentType && looksJson)) {
      bodyMode = 'json';
      bodyType = 'JSON Body';
    } else {
      bodyMode = 'text';
      if (!contentType) headers.push(['Content-Type', 'application/x-www-form-urlencoded']); // curl -d default
      bodyType = /x-www-form-urlencoded/i.test(contentType || 'application/x-www-form-urlencoded') ? 'Form Body' : 'Text Body';
    }
  }

  const request: RequestDefinition = {
    method: finalMethod as HttpMethod,
    url,
    params: [...parseParamsFromUrl(url), emptyRow()],
    headers: [...headers.map(([k, v]) => row(k, v)), emptyRow()],
    bodyMode,
    body,
    ...(form.length ? { formFields: [...form, emptyFormField()] } : {}),
    auth,
    tests: [],
    ...(insecure ? { verifySsl: false } : {}),
  };
  return {
    request,
    summary: { method: request.method, url, headerCount: headers.length, bodyType },
  };
}

// ---------- export ----------

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Multi-line bash command for a prepared (variables + auth applied) request. */
export function toCurl(p: Pick<PreparedRequest, 'method' | 'url' | 'headers' | 'body' | 'verifySsl' | 'multipart'>): string {
  const parts: string[] = [];
  const first = p.method === 'GET' ? 'curl' : p.method === 'HEAD' ? 'curl --head' : `curl -X ${p.method}`;
  parts.push(`${first} ${shellQuote(p.url)}`);
  for (const [k, v] of p.headers) parts.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  for (const f of p.multipart ?? []) {
    if (f.value !== undefined && f.fileName === undefined) parts.push(`--form-string ${shellQuote(`${f.name}=${f.value}`)}`);
    else parts.push(`-F ${shellQuote(`${f.name}=@${f.filePath ?? f.fileName ?? 'file'}${f.contentType ? `;type=${f.contentType}` : ''}`)}`);
  }
  if (p.body !== null && p.body !== '') parts.push(`--data-raw ${shellQuote(p.body)}`);
  if (!p.verifySsl) parts.push('--insecure');
  return parts.join(' \\\n  ');
}
