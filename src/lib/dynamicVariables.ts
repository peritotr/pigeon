/**
 * Built-in `{{$name}}` variables that produce a fresh value every time they are resolved.
 * Names follow Postman's dynamic variables so imported collections keep working.
 * An environment variable with the same name (e.g. `$timestamp`) takes precedence.
 */

export interface DynamicVariable {
  name: string;
  description: string;
  generate: () => string;
}

const FIRST = ['Ada', 'Alan', 'Grace', 'Linus', 'Margaret', 'Ken', 'Barbara', 'Dennis', 'Radia', 'Tim', 'Frances', 'Edsger'];
const LAST = ['Lovelace', 'Turing', 'Hopper', 'Torvalds', 'Hamilton', 'Thompson', 'Liskov', 'Ritchie', 'Perlman', 'Lee', 'Allen', 'Dijkstra'];
const WORDS = ['alpha', 'bridge', 'cloud', 'delta', 'ember', 'falcon', 'garden', 'harbor', 'island', 'jungle', 'kernel', 'lantern', 'meadow', 'nebula', 'orbit', 'prism'];
const CITIES = ['Istanbul', 'Berlin', 'Lisbon', 'Tokyo', 'Toronto', 'Nairobi', 'Lima', 'Oslo', 'Seoul', 'Austin'];
const COUNTRIES = ['Turkey', 'Germany', 'Portugal', 'Japan', 'Canada', 'Kenya', 'Peru', 'Norway', 'South Korea', 'United States'];
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'indigo', 'violet', 'black', 'white', 'teal'];
const DOMAINS = ['example.com', 'example.org', 'example.net'];
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const DAY_MS = 86_400_000;

/** Uniform integer in [min, max]. */
function int(min: number, max: number): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return min + (buf[0] % (max - min + 1));
}

const pick = <T,>(list: readonly T[]): T => list[int(0, list.length - 1)];

function uuid(): string {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const userName = () => `${pick(FIRST).toLowerCase()}.${pick(LAST).toLowerCase()}${int(1, 99)}`;

const LIST: DynamicVariable[] = [
  { name: '$guid', description: 'UUID v4', generate: uuid },
  { name: '$randomUUID', description: 'UUID v4', generate: uuid },
  { name: '$timestamp', description: 'Current Unix time in seconds', generate: () => String(Math.floor(Date.now() / 1000)) },
  { name: '$isoTimestamp', description: 'Current time in ISO 8601 (UTC)', generate: () => new Date().toISOString() },
  { name: '$randomInt', description: 'Integer between 0 and 1000', generate: () => String(int(0, 1000)) },
  { name: '$randomBoolean', description: 'true or false', generate: () => String(int(0, 1) === 1) },
  { name: '$randomAlphaNumeric', description: 'Single letter or digit', generate: () => pick([...ALNUM]) },
  { name: '$randomWord', description: 'Random word', generate: () => pick(WORDS) },
  { name: '$randomFirstName', description: 'First name', generate: () => pick(FIRST) },
  { name: '$randomLastName', description: 'Last name', generate: () => pick(LAST) },
  { name: '$randomFullName', description: 'First and last name', generate: () => `${pick(FIRST)} ${pick(LAST)}` },
  { name: '$randomUserName', description: 'User name', generate: userName },
  { name: '$randomEmail', description: 'Email address on a reserved example domain', generate: () => `${userName()}@${pick(DOMAINS)}` },
  { name: '$randomPhoneNumber', description: 'Phone number (555 range)', generate: () => `555-${String(int(0, 999)).padStart(3, '0')}-${String(int(0, 9999)).padStart(4, '0')}` },
  { name: '$randomCity', description: 'City', generate: () => pick(CITIES) },
  { name: '$randomCountry', description: 'Country', generate: () => pick(COUNTRIES) },
  { name: '$randomColor', description: 'Color name', generate: () => pick(COLORS) },
  { name: '$randomIP', description: 'IPv4 address', generate: () => [int(1, 254), int(0, 255), int(0, 255), int(1, 254)].join('.') },
  { name: '$randomPrice', description: 'Price between 1.00 and 1000.00', generate: () => (int(100, 100_000) / 100).toFixed(2) },
  { name: '$randomDatePast', description: 'Date within the past year (ISO 8601)', generate: () => new Date(Date.now() - int(1, 365) * DAY_MS).toISOString() },
  { name: '$randomDateFuture', description: 'Date within the next year (ISO 8601)', generate: () => new Date(Date.now() + int(1, 365) * DAY_MS).toISOString() },
];

export const DYNAMIC_VARIABLES: readonly DynamicVariable[] = LIST;

const BY_NAME = new Map(LIST.map((d) => [d.name, d]));

export function dynamicVariable(name: string): DynamicVariable | undefined {
  return BY_NAME.get(name);
}

export function isDynamicVariable(name: string): boolean {
  return BY_NAME.has(name);
}
