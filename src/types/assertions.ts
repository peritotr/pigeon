export type AssertionSource = 'status' | 'time' | 'jsonpath' | 'header';
export type AssertionOperator = 'equals' | 'less_than' | 'exists' | 'contains';

/** A declarative response test (design § 6). Stored with the request. */
export interface Assertion {
  id: string;
  enabled: boolean;
  source: AssertionSource;
  /** JSON path (`$.data.id`) or header name; unused for status/time. */
  path: string;
  operator: AssertionOperator;
  expected: string;
}

export interface AssertionResult {
  id: string;
  pass: boolean;
  /** e.g. "Response Time less than 100 ms" */
  label: string;
  /** e.g. "less than 100 ms" */
  expectedText: string;
  /** e.g. "142 ms" */
  actualText: string;
}

export interface TestRun {
  results: AssertionResult[];
  passed: number;
  failed: number;
  durationMs: number;
}

/** Stores a value from the response into the active environment (or Global). */
export interface Capture {
  id: string;
  enabled: boolean;
  source: 'jsonpath' | 'header' | 'status';
  /** JSON path or header name. */
  path: string;
  variable: string;
}

export interface CaptureResult {
  id: string;
  variable: string;
  ok: boolean;
  value: string;
  /** Environment that received the value (set when applied). */
  environment?: string;
  error?: string;
}

export const SOURCE_LABELS: Record<AssertionSource, string> = {
  status: 'Status Code',
  time: 'Response Time',
  jsonpath: 'JSON Path',
  header: 'Header',
};

export const OPERATOR_LABELS: Record<AssertionOperator, string> = {
  equals: 'equals',
  less_than: 'less than',
  exists: 'exists',
  contains: 'contains',
};
