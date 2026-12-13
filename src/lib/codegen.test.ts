import { describe, expect, it } from 'vitest';
import { CODE_LANGUAGES, generateCode, type CodegenInput } from './codegen';

const input: CodegenInput = {
  method: 'POST',
  url: 'https://api.test/v1/orders?x=1',
  headers: [
    ['Content-Type', 'application/json'],
    ['X-Note', `it's "quoted" $HOME \\ ok`],
  ],
  body: '{"name":"Ayşe","note":"line1\\nline2","price":"$5"}',
  verifySsl: true,
};

describe('generateCode', () => {
  it('produces code for every language', () => {
    for (const l of CODE_LANGUAGES) {
      const code = generateCode(l.id, input);
      expect(code.length, l.id).toBeGreaterThan(40);
      expect(code, l.id).toContain('api.test/v1/orders');
    }
  });

  it('escapes string literals per language', () => {
    expect(generateCode('js-fetch', input)).toContain(`"X-Note": "it's \\"quoted\\" $HOME \\\\ ok"`);
    expect(generateCode('kotlin', input)).toContain(`.addHeader("X-Note", "it's \\"quoted\\" \\$HOME \\\\ ok")`);
    expect(generateCode('php', input)).toContain(`'X-Note' => 'it\\'s "quoted" $HOME \\\\ ok'`);
    expect(generateCode('ruby', input)).toContain(`request['X-Note'] = 'it\\'s "quoted" $HOME \\\\ ok'`);
    expect(generateCode('powershell', input)).toContain(`'X-Note' = 'it''s "quoted" $HOME \\ ok'`);
    expect(generateCode('dart', input)).toContain(`'X-Note': 'it\\'s "quoted" \\$HOME \\\\ ok'`);
    expect(generateCode('httpie', input)).toContain(`'X-Note:it'\\''s "quoted" $HOME \\ ok'`);
  });

  it('keeps JSON bodies byte-exact in C-like languages', () => {
    const literal = JSON.stringify(input.body);
    for (const id of ['js-fetch', 'python', 'go', 'java', 'csharp'] as const) {
      expect(generateCode(id, input), id).toContain(literal);
    }
  });

  it('uses \\u{…} escapes for Rust and Swift control characters', () => {
    const ctl = { ...input, body: 'a\u0001b' };
    expect(generateCode('rust', ctl)).toContain('.body("a\\u{1}b")');
    expect(generateCode('swift', ctl)).toContain('"a\\u{1}b".data(using: .utf8)');
  });

  it('omits body handling for GET and reflects SSL settings', () => {
    const get: CodegenInput = { method: 'GET', url: 'https://a.test', headers: [], body: null, verifySsl: false };
    expect(generateCode('python', get)).toBe(
      'import requests\n\nurl = "https://a.test"\n\nresponse = requests.request("GET", url, verify=False)\n\nprint(response.status_code)\nprint(response.text)',
    );
    expect(generateCode('go', get)).toContain('http.NewRequest("GET", "https://a.test", nil)');
    expect(generateCode('go', get)).toContain('InsecureSkipVerify: true');
    expect(generateCode('ruby', get)).toContain("Net::HTTPGenericRequest.new('GET', false, true, uri.request_uri)");
    expect(generateCode('csharp', get)).toContain('DangerousAcceptAnyServerCertificateValidator');
  });

  it('emits multipart bodies where supported and a note elsewhere', () => {
    const mp: CodegenInput = {
      method: 'POST', url: 'https://up.test', headers: [], body: null, verifySsl: true,
      multipart: [{ name: 'title', value: 'Hi' }, { name: 'doc', fileName: 'a.pdf', filePath: '/tmp/a.pdf', contentType: 'application/pdf' }],
    };
    expect(generateCode('curl', mp)).toContain(`-F 'doc=@/tmp/a.pdf;type=application/pdf'`);
    expect(generateCode('httpie', mp)).toContain(`--multipart POST`);
    expect(generateCode('python', mp)).toContain('"doc": ("a.pdf", open("/tmp/a.pdf", "rb"), "application/pdf"),');
    expect(generateCode('js-fetch', mp)).toContain('form.append("title", "Hi");');
    expect(generateCode('go', mp).split('\n')[0]).toBe('// multipart/form-data body is not generated for this language; fields: title=Hi, doc (file: /tmp/a.pdf)');
    expect(generateCode('ruby', mp).startsWith('# multipart')).toBe(true);
    expect(generateCode('php', mp).split('\n')[1]).toMatch(/^\/\/ multipart/);
  });

  it('uses the request content type for typed bodies', () => {
    expect(generateCode('csharp', input)).toContain('Encoding.UTF8, "application/json")');
    expect(generateCode('csharp', input)).not.toContain('TryAddWithoutValidation("Content-Type"');
    expect(generateCode('kotlin', input)).toContain('.toRequestBody("application/json".toMediaType())');
  });
});
