import { describe, expect, it } from 'vitest';
import { clientCertificateFor, hostMatches, sanitizeCertificates, tlsFor } from './certificates';
import { prepareRequest } from './requestBuilder';
import { blankRequest } from './requestModel';
import { EMPTY_SCOPE } from './variableResolver';
import { DEFAULT_SETTINGS, type ClientCertificate } from '../types/workspace';

const cert = (id: string, host: string, enabled = true): ClientCertificate => ({ id, host, certFile: `/c/${id}.pem`, keyFile: `/c/${id}.key`, enabled });

describe('hostMatches', () => {
  it('matches hosts, ports and wildcards', () => {
    expect(hostMatches('api.test', 'api.test', '443')).toBe(true);
    expect(hostMatches('API.test:8443', 'api.test', '8443')).toBe(true);
    expect(hostMatches('api.test:8443', 'api.test', '443')).toBe(false);
    expect(hostMatches('https://api.test/v1', 'api.test', '443')).toBe(true);
    expect(hostMatches('*.test', 'a.b.test', '443')).toBe(true);
    expect(hostMatches('*.test', 'test', '443')).toBe(false);
    expect(hostMatches('*', 'anything', '1')).toBe(true);
    expect(hostMatches('  ', 'x', '443')).toBe(false);
  });
});

describe('clientCertificateFor', () => {
  const clients = [cert('wild', '*.corp.test'), cert('off', 'api.corp.test', false), cert('exact', 'api.corp.test:443')];
  it('prefers exact hosts, skips disabled ones and plain http', () => {
    expect(clientCertificateFor('https://api.corp.test/x', clients)?.id).toBe('exact');
    expect(clientCertificateFor('https://other.corp.test', clients)?.id).toBe('wild');
    expect(clientCertificateFor('http://api.corp.test', clients)).toBeUndefined();
    expect(clientCertificateFor('not a url', clients)).toBeUndefined();
  });
});

describe('tlsFor', () => {
  it('adds CA files to every https request and a client certificate where it matches', () => {
    const certs = { caFiles: ['/ca.pem'], clients: [cert('a', 'api.test')] };
    expect(tlsFor('https://api.test/', certs)).toEqual({ caFiles: ['/ca.pem'], clientCert: { certFile: '/c/a.pem', keyFile: '/c/a.key' } });
    expect(tlsFor('https://else.test/', certs)).toEqual({ caFiles: ['/ca.pem'] });
    expect(tlsFor('http://api.test/', certs)).toBeUndefined();
    expect(tlsFor('https://api.test/', { caFiles: [], clients: [] })).toBeUndefined();
  });

  it('is attached by prepareRequest', () => {
    const settings = { ...DEFAULT_SETTINGS, certificates: { caFiles: [], clients: [cert('a', 'api.test')] } };
    expect(prepareRequest(blankRequest('https://api.test/x'), EMPTY_SCOPE, settings).tls?.clientCert?.certFile).toBe('/c/a.pem');
    expect(prepareRequest(blankRequest('https://api.test/x'), EMPTY_SCOPE, DEFAULT_SETTINGS).tls).toBeUndefined();
  });
});

describe('sanitizeCertificates', () => {
  it('fills defaults and drops junk', () => {
    expect(sanitizeCertificates(undefined)).toEqual({ caFiles: [], clients: [] });
    expect(sanitizeCertificates({ caFiles: ['/a', 3, ''], clients: [null, { host: 'x', certFile: '/c', keyFile: '/k', enabled: false }] })).toEqual({
      caFiles: ['/a'],
      clients: [{ id: 'cert-1', host: 'x', certFile: '/c', keyFile: '/k', enabled: false }],
    });
  });
});
