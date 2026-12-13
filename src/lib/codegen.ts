import type { HttpMethod, MultipartPart } from '../types/http';
import { shellQuote, toCurl } from './curlParser';

/** What every generator needs: a prepared request (variables optionally kept as {{…}}). */
export interface CodegenInput {
  method: HttpMethod;
  url: string;
  headers: Array<[string, string]>;
  body: string | null;
  multipart?: MultipartPart[];
  verifySsl: boolean;
}

export type CodeLanguageId =
  | 'curl' | 'httpie' | 'powershell' | 'js-fetch' | 'js-axios' | 'python' | 'go' | 'rust'
  | 'java' | 'kotlin' | 'csharp' | 'php' | 'ruby' | 'swift' | 'dart';

export interface CodeLanguage {
  id: CodeLanguageId;
  label: string;
  sub: string;
  /** Syntax mode key used by the viewer. */
  mode: 'shell' | 'powershell' | 'javascript' | 'python' | 'go' | 'rust' | 'java' | 'kotlin' | 'csharp' | 'php' | 'ruby' | 'swift' | 'dart';
}

export const CODE_LANGUAGES: CodeLanguage[] = [
  { id: 'curl', label: 'cURL', sub: 'shell', mode: 'shell' },
  { id: 'httpie', label: 'HTTPie', sub: 'shell', mode: 'shell' },
  { id: 'powershell', label: 'PowerShell', sub: 'Invoke-RestMethod', mode: 'powershell' },
  { id: 'js-fetch', label: 'JavaScript', sub: 'fetch', mode: 'javascript' },
  { id: 'js-axios', label: 'JavaScript', sub: 'axios', mode: 'javascript' },
  { id: 'python', label: 'Python', sub: 'requests', mode: 'python' },
  { id: 'go', label: 'Go', sub: 'net/http', mode: 'go' },
  { id: 'rust', label: 'Rust', sub: 'reqwest', mode: 'rust' },
  { id: 'java', label: 'Java', sub: 'HttpClient', mode: 'java' },
  { id: 'kotlin', label: 'Kotlin', sub: 'OkHttp', mode: 'kotlin' },
  { id: 'csharp', label: 'C#', sub: 'HttpClient', mode: 'csharp' },
  { id: 'php', label: 'PHP', sub: 'Guzzle', mode: 'php' },
  { id: 'ruby', label: 'Ruby', sub: 'Net::HTTP', mode: 'ruby' },
  { id: 'swift', label: 'Swift', sub: 'URLSession', mode: 'swift' },
  { id: 'dart', label: 'Dart', sub: 'http', mode: 'dart' },
];

// ---------- string literal escaping per language ----------

/** "…" with JSON escapes — valid in JS, Python, Go, Java, C#. */
const dq = (s: string) => JSON.stringify(s);
/** Kotlin "…": JSON escapes plus `$` (string templates). */
const kotlinStr = (s: string) => dq(s).replace(/\$/g, '\\$');
/** Rust / Swift "…": they use \u{…} instead of \uXXXX. */
function braceUnicodeStr(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (c < 0x20 || c === 0x7f) out += `\\u{${c.toString(16)}}`;
    else out += ch;
  }
  return `${out}"`;
}
/** '…' where only \ and ' are special (PHP, Ruby). */
const sq = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
/** PowerShell '…': quotes are doubled, nothing else is special. */
const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** Dart '…': escapes like JS plus `$` interpolation. */
function dartStr(s: string): string {
  const body = JSON.stringify(s).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'").replace(/\$/g, '\\$');
  return `'${body}'`;
}

function contentType(headers: Array<[string, string]>): string | undefined {
  return headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1];
}

const hasBody = (i: CodegenInput) => i.body !== null && i.body !== '';
const isFile = (f: MultipartPart) => f.fileName !== undefined || f.filePath !== undefined || f.dataBase64 !== undefined;
const filePathOf = (f: MultipartPart) => f.filePath ?? f.fileName ?? 'file';

// ---------- generators ----------

const GENERATORS: Record<CodeLanguageId, (i: CodegenInput) => string> = {
  curl: (i) => toCurl(i),

  httpie(i) {
    const parts = [`http${i.verifySsl ? '' : ' --verify=no'}${i.multipart ? ' --multipart' : ''} ${i.method} ${shellQuote(i.url)}`];
    for (const [k, v] of i.headers) parts.push(shellQuote(`${k}:${v}`));
    for (const f of i.multipart ?? []) parts.push(shellQuote(isFile(f) ? `${f.name}@${filePathOf(f)}` : `${f.name}=${f.value ?? ''}`));
    if (hasBody(i)) parts.push(`--raw ${shellQuote(i.body as string)}`);
    return parts.join(' \\\n  ');
  },

  powershell(i) {
    const lines: string[] = [];
    if (i.headers.length) {
      lines.push('$headers = @{');
      for (const [k, v] of i.headers) lines.push(`    ${psq(k)} = ${psq(v)}`);
      lines.push('}');
    }
    if (hasBody(i)) lines.push(`$body = ${psq(i.body as string)}`);
    const args = [`-Uri ${psq(i.url)}`, `-Method ${i.method}`];
    if (i.headers.length) args.push('-Headers $headers');
    if (hasBody(i)) args.push('-Body $body');
    if (!i.verifySsl) args.push('-SkipCertificateCheck');
    lines.push('', `$response = Invoke-RestMethod ${args.join(' ')}`, '$response');
    return lines.join('\n').replace(/^\n/, '');
  },

  'js-fetch'(i) {
    const lines: string[] = [];
    if (i.multipart) {
      lines.push('const form = new FormData();');
      for (const f of i.multipart) {
        lines.push(
          isFile(f)
            ? `form.append(${dq(f.name)}, new Blob([await fs.readFile(${dq(filePathOf(f))})]${f.contentType ? `, { type: ${dq(f.contentType)} }` : ''}), ${dq(f.fileName ?? 'file')});`
            : `form.append(${dq(f.name)}, ${dq(f.value ?? '')});`,
        );
      }
      if (i.multipart.some(isFile)) lines.unshift('import fs from "node:fs/promises";', '');
      lines.push('');
    }
    lines.push(`const response = await fetch(${dq(i.url)}, {`, `  method: ${dq(i.method)},`);
    if (i.headers.length) {
      lines.push('  headers: {');
      for (const [k, v] of i.headers) lines.push(`    ${dq(k)}: ${dq(v)},`);
      lines.push('  },');
    }
    if (hasBody(i)) lines.push(`  body: ${dq(i.body as string)},`);
    if (i.multipart) lines.push('  body: form,');
    lines.push('});', '', 'console.log(response.status);', 'console.log(await response.text());');
    if (!i.verifySsl) lines.unshift('// Node.js: SSL verification is disabled for this request (NODE_TLS_REJECT_UNAUTHORIZED=0).', '');
    return lines.join('\n');
  },

  'js-axios'(i) {
    const lines = ['import axios from "axios";'];
    if (!i.verifySsl) lines.push('import https from "node:https";');
    lines.push('', 'const response = await axios.request({', `  method: ${dq(i.method.toLowerCase())},`, `  url: ${dq(i.url)},`);
    if (i.headers.length) {
      lines.push('  headers: {');
      for (const [k, v] of i.headers) lines.push(`    ${dq(k)}: ${dq(v)},`);
      lines.push('  },');
    }
    if (hasBody(i)) lines.push(`  data: ${dq(i.body as string)},`);
    if (!i.verifySsl) lines.push('  httpsAgent: new https.Agent({ rejectUnauthorized: false }),');
    lines.push('  validateStatus: () => true,', '});', '', 'console.log(response.status);', 'console.log(response.data);');
    return lines.join('\n');
  },

  python(i) {
    const lines = ['import requests', '', `url = ${dq(i.url)}`];
    if (i.headers.length) {
      lines.push('headers = {');
      for (const [k, v] of i.headers) lines.push(`    ${dq(k)}: ${dq(v)},`);
      lines.push('}');
    }
    if (hasBody(i)) lines.push(`payload = ${dq(i.body as string)}`);
    const texts = (i.multipart ?? []).filter((f) => !isFile(f));
    const fileParts = (i.multipart ?? []).filter(isFile);
    if (texts.length) {
      lines.push('data = {');
      for (const f of texts) lines.push(`    ${dq(f.name)}: ${dq(f.value ?? '')},`);
      lines.push('}');
    }
    if (fileParts.length) {
      lines.push('files = {');
      for (const f of fileParts) lines.push(`    ${dq(f.name)}: (${dq(f.fileName ?? 'file')}, open(${dq(filePathOf(f))}, "rb")${f.contentType ? `, ${dq(f.contentType)}` : ''}),`);
      lines.push('}');
    }
    const args = [dq(i.method), 'url'];
    if (i.headers.length) args.push('headers=headers');
    if (hasBody(i)) args.push('data=payload.encode("utf-8")');
    if (texts.length) args.push('data=data');
    if (fileParts.length) args.push('files=files');
    if (!i.verifySsl) args.push('verify=False');
    lines.push('', `response = requests.request(${args.join(', ')})`, '', 'print(response.status_code)', 'print(response.text)');
    return lines.join('\n');
  },

  go(i) {
    const imports = ['"fmt"', '"io"', '"net/http"'];
    if (hasBody(i)) imports.push('"strings"');
    if (!i.verifySsl) imports.unshift('"crypto/tls"');
    const lines = ['package main', '', 'import (', ...imports.map((x) => `\t${x}`), ')', '', 'func main() {'];
    lines.push(hasBody(i) ? `\tbody := strings.NewReader(${dq(i.body as string)})` : '');
    lines.push(`\treq, err := http.NewRequest(${dq(i.method)}, ${dq(i.url)}, ${hasBody(i) ? 'body' : 'nil'})`);
    lines.push('\tif err != nil {', '\t\tpanic(err)', '\t}');
    for (const [k, v] of i.headers) lines.push(`\treq.Header.Add(${dq(k)}, ${dq(v)})`);
    lines.push('');
    if (!i.verifySsl) {
      lines.push('\tclient := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}');
    } else {
      lines.push('\tclient := http.DefaultClient');
    }
    lines.push(
      '\tres, err := client.Do(req)',
      '\tif err != nil {',
      '\t\tpanic(err)',
      '\t}',
      '\tdefer res.Body.Close()',
      '',
      '\tdata, _ := io.ReadAll(res.Body)',
      '\tfmt.Println(res.Status)',
      '\tfmt.Println(string(data))',
      '}',
    );
    return lines.filter((l, idx, all) => !(l === '' && all[idx - 1] === 'func main() {')).join('\n');
  },

  rust(i) {
    const lines = [
      '#[tokio::main]',
      'async fn main() -> Result<(), reqwest::Error> {',
      `    let client = reqwest::Client::builder()${i.verifySsl ? '' : '.danger_accept_invalid_certs(true)'}.build()?;`,
      '    let res = client',
      `        .request(reqwest::Method::from_bytes(b${braceUnicodeStr(i.method)}).unwrap(), ${braceUnicodeStr(i.url)})`,
    ];
    for (const [k, v] of i.headers) lines.push(`        .header(${braceUnicodeStr(k)}, ${braceUnicodeStr(v)})`);
    if (hasBody(i)) lines.push(`        .body(${braceUnicodeStr(i.body as string)})`);
    lines.push('        .send()', '        .await?;', '', '    println!("{}", res.status());', '    println!("{}", res.text().await?);', '    Ok(())', '}');
    return lines.join('\n');
  },

  java(i) {
    const publisher = hasBody(i) ? `HttpRequest.BodyPublishers.ofString(${dq(i.body as string)})` : 'HttpRequest.BodyPublishers.noBody()';
    const lines = [
      'import java.net.URI;',
      'import java.net.http.HttpClient;',
      'import java.net.http.HttpRequest;',
      'import java.net.http.HttpResponse;',
      '',
      'public class Main {',
      '    public static void main(String[] args) throws Exception {',
    ];
    if (!i.verifySsl) lines.push('        // SSL verification is off for this request: configure an SSLContext that trusts all certificates.');
    lines.push('        HttpClient client = HttpClient.newHttpClient();', '        HttpRequest request = HttpRequest.newBuilder()', `            .uri(URI.create(${dq(i.url)}))`);
    for (const [k, v] of i.headers) lines.push(`            .header(${dq(k)}, ${dq(v)})`);
    lines.push(
      `            .method(${dq(i.method)}, ${publisher})`,
      '            .build();',
      '',
      '        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());',
      '        System.out.println(response.statusCode());',
      '        System.out.println(response.body());',
      '    }',
      '}',
    );
    return lines.join('\n');
  },

  kotlin(i) {
    const ct = contentType(i.headers) ?? 'text/plain';
    const lines = [
      'import okhttp3.MediaType.Companion.toMediaType',
      'import okhttp3.OkHttpClient',
      'import okhttp3.Request',
      'import okhttp3.RequestBody.Companion.toRequestBody',
      '',
      'fun main() {',
    ];
    if (!i.verifySsl) lines.push('    // SSL verification is off for this request: configure an sslSocketFactory that trusts all certificates.');
    lines.push('    val client = OkHttpClient()');
    if (hasBody(i)) lines.push(`    val body = ${kotlinStr(i.body as string)}.toRequestBody(${kotlinStr(ct)}.toMediaType())`);
    lines.push('    val request = Request.Builder()', `        .url(${kotlinStr(i.url)})`, `        .method(${kotlinStr(i.method)}, ${hasBody(i) ? 'body' : 'null'})`);
    for (const [k, v] of i.headers) lines.push(`        .addHeader(${kotlinStr(k)}, ${kotlinStr(v)})`);
    lines.push('        .build()', '', '    client.newCall(request).execute().use { response ->', '        println(response.code)', '        println(response.body?.string())', '    }', '}');
    return lines.join('\n');
  },

  csharp(i) {
    const ct = contentType(i.headers);
    const lines = ['using System.Net.Http;', 'using System.Text;', ''];
    if (!i.verifySsl) {
      lines.push(
        'var handler = new HttpClientHandler',
        '{',
        '    ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator,',
        '};',
        'using var client = new HttpClient(handler);',
      );
    } else lines.push('using var client = new HttpClient();');
    lines.push(`var request = new HttpRequestMessage(new HttpMethod(${dq(i.method)}), ${dq(i.url)});`);
    for (const [k, v] of i.headers) {
      if (k.toLowerCase() !== 'content-type') lines.push(`request.Headers.TryAddWithoutValidation(${dq(k)}, ${dq(v)});`);
    }
    if (hasBody(i)) {
      lines.push(`request.Content = new StringContent(${dq(i.body as string)}, Encoding.UTF8, ${dq((ct ?? 'text/plain').split(';')[0].trim())});`);
    }
    lines.push(
      '',
      'using var response = await client.SendAsync(request);',
      'Console.WriteLine((int)response.StatusCode);',
      'Console.WriteLine(await response.Content.ReadAsStringAsync());',
    );
    return lines.join('\n');
  },

  php(i) {
    const lines = ['<?php', "require 'vendor/autoload.php';", '', '$client = new GuzzleHttp\\Client();', `$response = $client->request(${sq(i.method)}, ${sq(i.url)}, [`];
    if (i.headers.length) {
      lines.push("    'headers' => [");
      for (const [k, v] of i.headers) lines.push(`        ${sq(k)} => ${sq(v)},`);
      lines.push('    ],');
    }
    if (hasBody(i)) lines.push(`    'body' => ${sq(i.body as string)},`);
    if (!i.verifySsl) lines.push("    'verify' => false,");
    lines.push("    'http_errors' => false,", ']);', '', 'echo $response->getStatusCode(), PHP_EOL;', 'echo $response->getBody();');
    return lines.join('\n');
  },

  ruby(i) {
    const lines = ["require 'net/http'", "require 'uri'", '', `uri = URI(${sq(i.url)})`, 'http = Net::HTTP.new(uri.host, uri.port)', "http.use_ssl = uri.scheme == 'https'"];
    if (!i.verifySsl) lines.push('http.verify_mode = OpenSSL::SSL::VERIFY_NONE');
    lines.push('', `request = Net::HTTPGenericRequest.new(${sq(i.method)}, ${hasBody(i)}, ${i.method !== 'HEAD'}, uri.request_uri)`);
    for (const [k, v] of i.headers) lines.push(`request[${sq(k)}] = ${sq(v)}`);
    if (hasBody(i)) lines.push(`request.body = ${sq(i.body as string)}`);
    lines.push('', 'response = http.request(request)', 'puts response.code', 'puts response.body');
    return lines.join('\n');
  },

  swift(i) {
    const lines = ['import Foundation', ''];
    if (!i.verifySsl) lines.push('// SSL verification is off for this request: use a URLSessionDelegate that accepts the server trust.', '');
    lines.push(`var request = URLRequest(url: URL(string: ${braceUnicodeStr(i.url)})!)`, `request.httpMethod = ${braceUnicodeStr(i.method)}`);
    for (const [k, v] of i.headers) lines.push(`request.setValue(${braceUnicodeStr(v)}, forHTTPHeaderField: ${braceUnicodeStr(k)})`);
    if (hasBody(i)) lines.push(`request.httpBody = ${braceUnicodeStr(i.body as string)}.data(using: .utf8)`);
    lines.push(
      '',
      'let (data, response) = try await URLSession.shared.data(for: request)',
      'print((response as? HTTPURLResponse)?.statusCode ?? 0)',
      'print(String(decoding: data, as: UTF8.self))',
    );
    return lines.join('\n');
  },

  dart(i) {
    const lines = ["import 'package:http/http.dart' as http;", '', 'Future<void> main() async {'];
    if (!i.verifySsl) lines.push('  // SSL verification is off for this request: use an IOClient with badCertificateCallback.');
    lines.push(`  final request = http.Request(${dartStr(i.method)}, Uri.parse(${dartStr(i.url)}));`);
    if (i.headers.length) {
      lines.push('  request.headers.addAll({');
      for (const [k, v] of i.headers) lines.push(`    ${dartStr(k)}: ${dartStr(v)},`);
      lines.push('  });');
    }
    if (hasBody(i)) lines.push(`  request.body = ${dartStr(i.body as string)};`);
    lines.push('', '  final response = await http.Response.fromStream(await request.send());', '  print(response.statusCode);', '  print(response.body);', '}');
    return lines.join('\n');
  },
};

const MULTIPART_NATIVE = new Set<CodeLanguageId>(['curl', 'httpie', 'python', 'js-fetch']);
const COMMENT: Partial<Record<CodeLanguageId, string>> = { powershell: '#', ruby: '#' };

export function generateCode(lang: CodeLanguageId, input: CodegenInput): string {
  const code = GENERATORS[lang](input);
  if (!input.multipart || MULTIPART_NATIVE.has(lang)) return code;
  const c = COMMENT[lang] ?? '//';
  const fields = input.multipart.map((f) => `${f.name}${isFile(f) ? ` (file: ${filePathOf(f)})` : `=${f.value ?? ''}`}`).join(', ');
  const note = `${c} multipart/form-data body is not generated for this language; fields: ${fields}`;
  return lang === 'php' ? code.replace('<?php\n', `<?php\n${note}\n`) : `${note}\n${code}`;
}
