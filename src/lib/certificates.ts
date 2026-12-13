import type { TlsOptions } from '../types/http';
import type { CertificateSettings, ClientCertificate } from '../types/workspace';

/**
 * "*.example.com" matches sub.example.com (not example.com), "*" matches every host, and a pattern
 * without a port matches any port.
 */
export function hostMatches(pattern: string, host: string, port: string): boolean {
  const p = pattern.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!p) return false;
  if (p === '*') return true;
  const m = /^(.*?)(?::(\d+))?$/.exec(p) as RegExpExecArray;
  const [patternHost, patternPort] = [m[1], m[2]];
  if (patternPort && patternPort !== port) return false;
  const h = host.toLowerCase();
  if (patternHost.startsWith('*.')) return h.endsWith(patternHost.slice(1)) && h.length > patternHost.length - 1;
  return h === patternHost;
}

/** The first enabled client certificate whose host pattern matches the URL. */
export function clientCertificateFor(url: string, clients: ClientCertificate[]): ClientCertificate | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:') return undefined;
  const port = u.port || '443';
  // Exact hosts win over wildcards.
  const usable = clients.filter((c) => c.enabled && c.host.trim() && c.certFile && c.keyFile);
  return usable.find((c) => !c.host.includes('*') && hostMatches(c.host, u.hostname, port)) ?? usable.find((c) => hostMatches(c.host, u.hostname, port));
}

/** TLS options for a request, or undefined when nothing applies (keeps payloads unchanged). */
export function tlsFor(url: string, certs: CertificateSettings | undefined): TlsOptions | undefined {
  if (!certs || !/^https:/i.test(url.trim())) return undefined;
  const caFiles = certs.caFiles.filter(Boolean);
  const client = clientCertificateFor(url, certs.clients);
  if (!caFiles.length && !client) return undefined;
  return { caFiles, ...(client ? { clientCert: { certFile: client.certFile, keyFile: client.keyFile } } : {}) };
}

export function sanitizeCertificates(raw: unknown): CertificateSettings {
  const o = raw && typeof raw === 'object' ? (raw as Partial<CertificateSettings>) : {};
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    caFiles: (Array.isArray(o.caFiles) ? o.caFiles : []).map(str).filter(Boolean),
    clients: (Array.isArray(o.clients) ? o.clients : [])
      .filter((c): c is ClientCertificate => !!c && typeof c === 'object')
      .map((c, i) => ({ id: str(c.id) || `cert-${i + 1}`, host: str(c.host), certFile: str(c.certFile), keyFile: str(c.keyFile), enabled: c.enabled !== false })),
  };
}
