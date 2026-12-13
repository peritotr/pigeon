/**
 * AWS Signature Version 4 (header form). Sync, so prepareRequest can sign right after building
 * the request. https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 */
import { hmac, sha256, textBytes, toHex } from './hash';

export interface AwsCredentials {
  accessKey: string;
  secretKey: string;
  sessionToken?: string;
  region: string;
  service: string;
}

export interface SignableRequest {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  /** Text body; null when there is none. `unsignedPayload` for bodies that cannot be hashed (files). */
  body: string | null;
  unsignedPayload?: boolean;
}

/** RFC 3986 encoding as AWS wants it (unreserved characters only). */
export function awsEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

function canonicalUri(url: URL, service: string): string {
  const segments = url.pathname.split('/');
  if (service === 's3') return segments.map((seg) => awsEncode(safeDecode(seg))).join('/') || '/';
  // Other services: normalise . and .. and encode each (already encoded) segment once more.
  const out: string[] = [];
  for (const seg of segments.slice(1)) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') out.pop();
    else out.push(awsEncode(awsEncode(safeDecode(seg))));
  }
  const trailing = url.pathname.length > 1 && url.pathname.endsWith('/') && out.length ? '/' : '';
  return `/${out.join('/')}${trailing}`;
}

function canonicalQuery(url: URL): string {
  const pairs = url.search
    .slice(1)
    .split('&')
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('=');
      const k = i < 0 ? p : p.slice(0, i);
      const v = i < 0 ? '' : p.slice(i + 1);
      return [awsEncode(safeDecode(k)), awsEncode(safeDecode(v))] as const;
    });
  pairs.sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

/** "20150830T123600Z" */
export function amzDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/**
 * Returns the headers to add (Authorization, X-Amz-Date, X-Amz-Security-Token and, for S3,
 * X-Amz-Content-Sha256). Signs host, content-type and every x-amz-* header.
 */
export function signAwsV4(req: SignableRequest, cred: AwsCredentials, now = new Date()): Array<[string, string]> {
  const url = new URL(req.url);
  const service = cred.service.trim().toLowerCase();
  const region = cred.region.trim();
  const datetime = amzDate(now);
  const date = datetime.slice(0, 8);
  const payloadHash = req.unsignedPayload ? 'UNSIGNED-PAYLOAD' : toHex(sha256(textBytes(req.body ?? '')));

  const added: Array<[string, string]> = [['X-Amz-Date', datetime]];
  if (cred.sessionToken?.trim()) added.push(['X-Amz-Security-Token', cred.sessionToken.trim()]);
  if (service === 's3') added.push(['X-Amz-Content-Sha256', payloadHash]);

  const signed = new Map<string, string>();
  signed.set('host', url.host);
  for (const [k, v] of [...req.headers, ...added]) {
    const name = k.toLowerCase().trim();
    if (name === 'content-type' || name.startsWith('x-amz-')) signed.set(name, v.trim().replace(/\s+/g, ' '));
  }
  const names = [...signed.keys()].sort();
  const canonicalHeaders = names.map((n) => `${n}:${signed.get(n)}\n`).join('');
  const signedHeaders = names.join(';');

  const canonicalRequest = [req.method.toUpperCase(), canonicalUri(url, service), canonicalQuery(url), canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', datetime, scope, toHex(sha256(textBytes(canonicalRequest)))].join('\n');

  let key = hmac('sha256', textBytes(`AWS4${cred.secretKey}`), textBytes(date));
  key = hmac('sha256', key, textBytes(region));
  key = hmac('sha256', key, textBytes(service));
  key = hmac('sha256', key, textBytes('aws4_request'));
  const signature = toHex(hmac('sha256', key, textBytes(stringToSign)));

  added.push(['Authorization', `AWS4-HMAC-SHA256 Credential=${cred.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`]);
  return added;
}
