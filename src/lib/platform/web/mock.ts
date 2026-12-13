import type { MockServerAdapter } from '../types';

const UNSUPPORTED = 'The mock server runs in the desktop app or with the CLI (pigeon mock <collection.json>)';

/** Browsers cannot listen on a port. */
export const webMockAdapter: MockServerAdapter = {
  supported: false,
  start: () => Promise.reject(new Error(UNSUPPORTED)),
  stop: () => Promise.resolve(),
  status: () => Promise.resolve(null),
};
