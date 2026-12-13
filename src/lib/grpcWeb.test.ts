/// <reference types="node" />
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestGrpcWebServer } from '../../server/src/testing/grpcTestServer';
import { describeSources, grpcWebBase, invokeGrpcWeb, protobufjsCodec, rootFromSources } from './grpcWeb';
import type { PreparedRequest } from './requestBuilder';
import type { HttpResponsePayload } from '../types/http';

let srv: Awaited<ReturnType<typeof startTestGrpcWebServer>>;
beforeAll(async () => {
  srv = await startTestGrpcWebServer();
});
afterAll(async () => srv.close());

/** Minimal HTTP sender (what the platform adapters do). */
async function send(p: PreparedRequest): Promise<HttpResponsePayload> {
  const started = Date.now();
  const res = await fetch(p.url, { method: p.method, headers: Object.fromEntries(p.headers), body: p.body ?? undefined });
  const body = await res.text();
  return { status: res.status, statusText: res.statusText, timeMs: Date.now() - started, sizeBytes: body.length, headers: [...res.headers].map(([key, value]) => ({ key, value })), body, contentType: res.headers.get('content-type') ?? '', isBase64: false };
}

const prepared = (body: string): PreparedRequest => ({ method: 'POST', url: srv.url.replace('http://', 'grpc://'), headers: [['Authorization', 'Bearer w3b']], body, timeoutMs: 5000, followRedirects: true, verifySsl: true, unresolved: [] });
const sources = () => [{ name: 'echo.proto', content: srv.proto }];
const codec = protobufjsCodec();
const cfgOf = (method: string, extra = {}) => ({ service: 'test.v1.Echo', method, protoSources: sources(), ...extra });

describe('gRPC-Web', () => {
  it('describes services from .proto sources', async () => {
    const services = await describeSources(sources());
    expect(services[0].name).toBe('test.v1.Echo');
    expect(services[0].methods.map((m) => m.name)).toEqual(['Say', 'Count', 'Collect', 'Chat']);
    expect(JSON.parse(services[0].methods[0].template)).toEqual({ name: '', times: 0, inner: { flag: false } });
  });

  it('calls unary and server-streaming methods; status and trailers come from the trailer frame', async () => {
    const say = await invokeGrpcWeb(prepared('{"name":"ada"}'), cfgOf('Say'), codec, send);
    expect([say.code, say.codeName]).toEqual([0, 'OK']);
    expect(JSON.parse(say.responses[0])).toMatchObject({ text: 'web hello ada Bearer w3b', n: '1' });
    expect(say.metadata).toContainEqual(['x-web-trailer', 'yes']);
    expect(say.metadata).toContainEqual(['x-served-by', 'grpc-web']);
    const count = await invokeGrpcWeb(prepared('{"times":3}'), cfgOf('Count', { serverStreaming: true }), codec, send);
    expect(count.responses.map((r) => JSON.parse(r).text)).toEqual(['#1', '#2', '#3']);
    const missing = await invokeGrpcWeb(prepared('{"name":"missing"}'), cfgOf('Say'), codec, send);
    expect([missing.code, missing.codeName, missing.statusMessage]).toEqual([5, 'NOT_FOUND', 'no such name']);
  });

  it('reads the body when the desktop engine returns it as base64 (non-text content type)', async () => {
    const asDesktop = async (p: PreparedRequest) => {
      const r = await send(p);
      return { ...r, body: Buffer.from(r.body).toString('base64'), isBase64: true };
    };
    const r = await invokeGrpcWeb(prepared('{"times":2}'), cfgOf('Count', { serverStreaming: true }), codec, asDesktop);
    expect(r.responses).toHaveLength(2);
  });

  it('explains what gRPC-Web cannot do and bad input', async () => {
    await expect(invokeGrpcWeb(prepared('{}'), cfgOf('Chat'), codec, send)).rejects.toThrow(/unary and server-streaming methods only/);
    await expect(invokeGrpcWeb(prepared('{"x":1}'), cfgOf('Say'), codec, send)).rejects.toThrow(/unknown field "x"/);
    await expect(invokeGrpcWeb(prepared('{}'), { service: 'test.v1.Echo', method: 'Say' }, codec, send)).rejects.toThrow(/needs the .proto files/);
    await expect(rootFromSources([{ name: 'a.proto', content: 'syntax = "proto3"; import "b.proto";' }])).rejects.toThrow(/imports b.proto/);
    // A plain HTTP error (not a gRPC-Web endpoint) maps to a gRPC status.
    const notWeb = await invokeGrpcWeb({ ...prepared('{}'), url: `${srv.url}/nope` }, cfgOf('Say'), codec, async (p) => ({ ...(await send({ ...p, headers: [] })) }));
    expect(notWeb.codeName).toBe('UNKNOWN');
    expect(notWeb.statusMessage).toMatch(/HTTP 415 .*is this a gRPC-Web endpoint/);
    expect(grpcWebBase('grpcs://h:1')).toBe('https://h:1');
  });
});
