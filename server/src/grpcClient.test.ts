import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeGrpc, invokeGrpc, openGrpcStream, parseTarget, type GrpcCall, type StreamEvent } from './grpcClient';
import { startTestGrpcServer, type TestGrpcServer } from './testing/grpcTestServer';



let srv: TestGrpcServer;
let url = '';
let protoPath = '';

beforeAll(async () => {
  srv = await startTestGrpcServer();
  url = srv.url;
  protoPath = srv.protoPath;
});

afterAll(async () => {
  await srv.close();
});

const call = (method: string, messages: string[], extra: Partial<GrpcCall> = {}): GrpcCall => ({ url, service: 'test.v1.Echo', method, messages, metadata: [['Authorization', 'Bearer t0k']], timeoutMs: 5000, ...extra });

describe('Node gRPC client', () => {
  it('targets', () => {
    expect(parseTarget('grpc://localhost:50051')).toEqual({ address: 'localhost:50051', secure: false });
    expect(parseTarget('grpcs://api.test')).toEqual({ address: 'api.test:443', secure: true });
    expect(() => parseTarget('grpc://')).toThrow(/Invalid gRPC address/);
  });

  it('describes services from reflection and from .proto files the same way', async () => {
    const viaReflection = await describeGrpc({ url });
    const viaProto = await describeGrpc({ url, protoFiles: [protoPath] });
    for (const services of [viaReflection, viaProto]) {
      expect(services.map((s) => s.name)).toEqual(['test.v1.Echo']);
      expect(services[0].methods.map((m) => [m.name, m.clientStreaming, m.serverStreaming])).toEqual([['Say', false, false], ['Count', false, true], ['Collect', true, false], ['Chat', true, true]]);
      expect(JSON.parse(services[0].methods[0].template)).toEqual({ name: '', times: 0, inner: { flag: false } });
    }
  });

  it('runs all call types with metadata, and reports gRPC errors as results', async () => {
    const say = await invokeGrpc(call('Say', ['{"name":"ada"}']));
    expect([say.code, say.codeName]).toEqual([0, 'OK']);
    expect(JSON.parse(say.responses[0])).toMatchObject({ text: 'hello ada Bearer t0k', n: '1' });
    expect(say.metadata).toContainEqual(['x-served-by', 'node']);

    const seen: string[] = [];
    const count = await invokeGrpc(call('Count', ['{"times":3}'], { protoFiles: [protoPath] }), { onMessage: (m) => seen.push(m) });
    expect(count.responses).toHaveLength(3);
    expect(seen).toHaveLength(3);
    expect((await invokeGrpc(call('Collect', ['{"name":"a"}', '{"name":"b"}']))).responses[0]).toContain('"a,b"');
    const chat = await invokeGrpc(call('Chat', ['{"name":"x"}', '{"name":"y"}']));
    expect(chat.responses.map((r) => JSON.parse(r).text)).toEqual(['re: x', 're: y']);

    const missing = await invokeGrpc(call('Say', ['{"name":"missing"}']));
    expect([missing.code, missing.codeName, missing.statusMessage, missing.responses]).toEqual([5, 'NOT_FOUND', 'no such name', []]);
  });

  it('explains bad input, unknown methods and connection failures', async () => {
    await expect(invokeGrpc(call('Say', ['{"nope":1}']))).rejects.toThrow(/does not match test.v1.SayRequest: unknown field "nope"/);
    await expect(invokeGrpc(call('Say', ['{}', '{}']))).rejects.toThrow(/exactly one message/);
    await expect(invokeGrpc(call('Nope', ['{}']))).rejects.toThrow(/Method Nope is not in test.v1.Echo/);
    await expect(describeGrpc({ url: 'grpc://127.0.0.1:1', timeoutMs: 2000 })).rejects.toMatchObject({ kind: 'network' });
    await expect(describeGrpc({ url, protoFiles: ['/etc/hosts'] })).rejects.toThrow(/not a .proto file/);
    // snake_case field names are accepted too (proto3 JSON allows both).
    expect((await invokeGrpc(call('Count', ['{"times":1}']))).responses).toHaveLength(1);
  });

  it('interactive bidi stream: replies arrive before the request side ends', async () => {
    const events: StreamEvent[] = [];
    const stream = await openGrpcStream(call('Chat', []), (e) => events.push(e));
    const replies = () => events.filter((e) => e.kind === 'message').length;
    stream.send('{"name":"one"}');
    await expect.poll(replies).toBe(1);
    stream.send('{"name":"two"}');
    await expect.poll(replies).toBe(2);
    stream.end();
    await stream.done;
    const end = events.at(-1);
    expect(end?.kind).toBe('end');
    expect(end?.kind === 'end' && end.result.codeName).toBe('OK');
    expect(() => stream.send('{}')).toThrow(/not open/);
    await expect(openGrpcStream(call('Say', []), () => undefined)).rejects.toThrow(/not a client or bidi streaming method/);
  });

  it('uses .proto contents (protoSources) instead of paths or reflection', async () => {
    const { PROTO } = await import('./testing/grpcTestServer');
    const services = await describeGrpc({ url, protoSources: [{ name: 'echo.proto', content: PROTO }] });
    expect(services[0].methods.map((m) => m.name)).toContain('Chat');
    const r = await invokeGrpc(call('Say', ['{"name":"src"}'], { protoSources: [{ name: 'echo.proto', content: PROTO }] }));
    expect(JSON.parse(r.responses[0]).text).toBe('hello src Bearer t0k');
  });

  it('cancels', async () => {
    const ctrl = new AbortController();
    const p = invokeGrpc(call('Chat', ['{}']), { signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ kind: 'cancelled' });
  });
});
