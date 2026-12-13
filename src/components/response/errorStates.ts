import type { HttpErrorCode } from '../../types/http';
import type { Tone } from '../common/methodColors';

export interface ErrorPresentation {
  label: string;
  tone: Tone;
  title: string;
  causes?: string[];
}

/** Copy for the response panel's error states (design § 7). */
export function presentError(code: HttpErrorCode, timeoutMs: number): ErrorPresentation {
  switch (code) {
    case 'ECONNREFUSED':
      return {
        label: 'ECONNREFUSED',
        tone: 'danger',
        title: 'Connection refused',
        causes: [
          'The server is not running on this host',
          'Wrong port — nothing is listening on it',
          'A VPN or firewall is blocking the connection',
        ],
      };
    case 'ENOTFOUND':
      return {
        label: 'ENOTFOUND',
        tone: 'danger',
        title: 'Host could not be resolved',
        causes: ['The hostname is misspelled', 'DNS cannot resolve this host', 'You are offline or behind a captive portal'],
      };
    case 'TIMEOUT':
      return { label: 'TIMEOUT', tone: 'warning', title: `Request timed out after ${timeoutMs.toLocaleString('en-US')} ms` };
    case 'SELF_SIGNED_CERT':
      return {
        label: 'SELF_SIGNED_CERT',
        tone: 'danger',
        title: 'Certificate is not trusted',
        causes: ['The server presents a self-signed certificate', 'The issuing CA is not in the system trust store'],
      };
    case 'CERT_INVALID':
      return {
        label: 'CERT_INVALID',
        tone: 'danger',
        title: 'Certificate verification failed',
        causes: ['The certificate has expired or is not yet valid', 'The certificate does not match the hostname'],
      };
    case 'PROXY_UNAUTHORIZED':
      return {
        label: 'PROXY_UNAUTHORIZED',
        tone: 'warning',
        title: 'The web proxy requires an access token',
        causes: ['Set Settings → Web proxy token to the value of PROXY_TOKEN on the server'],
      };
    case 'BLOCKED_ADDRESS':
      return {
        label: 'BLOCKED_ADDRESS',
        tone: 'warning',
        title: 'The proxy refused a private or internal address',
        causes: ['The server runs with PROXY_BLOCK_PRIVATE=1', 'Use the desktop app to reach localhost or internal networks'],
      };
    case 'PROXY_UNREACHABLE':
      return { label: 'PROXY_UNREACHABLE', tone: 'warning', title: 'Web proxy is not reachable' };
    case 'INVALID_REQUEST':
      return { label: 'INVALID_REQUEST', tone: 'warning', title: 'The request could not be built' };
    case 'CANCELLED':
      return { label: 'CANCELLED', tone: 'neutral', title: 'Request cancelled' };
    case 'INTERNAL':
      return { label: 'INTERNAL_ERROR', tone: 'danger', title: 'Something went wrong' };
    default:
      return { label: 'NETWORK_ERROR', tone: 'danger', title: 'Request failed' };
  }
}
