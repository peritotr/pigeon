import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import 'protobufjs/ext/descriptor/index.js';

export const PROTO = `
syntax = "proto3";
package test.v1;
import "google/protobuf/timestamp.proto";
message SayRequest { string name = 1; int32 times = 2; Inner inner = 3; }
message Inner { bool flag = 1; }
message SayReply { string text = 1; int64 n = 2; google.protobuf.Timestamp at = 3; }
service Echo {
  rpc Say(SayRequest) returns (SayReply);
  rpc Count(SayRequest) returns (stream SayReply);
  rpc Collect(stream SayRequest) returns (SayReply);
  rpc Chat(stream SayRequest) returns (stream SayReply);
}
`;

export interface TestGrpcServer {
  url: string;
  protoPath: string;
  close(): Promise<void>;
}

/** grpc-js server for test.v1.Echo (unary, server/client/bidi streaming) with reflection v1. Test helper. */
export async function startTestGrpcServer(listenPort = 0): Promise<TestGrpcServer> {
  let dir = '';
  let protoPath = '';
  let server: grpc.Server;
  let url = '';

  dir = await mkdtemp(join(tmpdir(), 'grpc-node-'));
  protoPath = join(dir, 'echo.proto');
  await writeFile(protoPath, PROTO);
  const root = await new protobuf.Root().load(protoPath, { keepCase: false });
  root.resolveAll();
  const Req = root.lookupType('test.v1.SayRequest');
  const Rep = root.lookupType('test.v1.SayReply');
  const ser = (o: object) => Buffer.from(Rep.encode(Rep.fromObject(o)).finish());
  const de = (b: Buffer) => Req.toObject(Req.decode(b)) as { name?: string; times?: number };
  const def = (path: string, requestStream: boolean, responseStream: boolean) => ({ path, requestStream, responseStream, requestSerialize: ser, requestDeserialize: de, responseSerialize: ser, responseDeserialize: de, originalName: path });
  server = new grpc.Server();
  server.addService(
    { Say: def('/test.v1.Echo/Say', false, false), Count: def('/test.v1.Echo/Count', false, true), Collect: def('/test.v1.Echo/Collect', true, false), Chat: def('/test.v1.Echo/Chat', true, true) } as unknown as grpc.ServiceDefinition,
    {
      Say: (call: grpc.ServerUnaryCall<{ name?: string }, object>, cb: grpc.sendUnaryData<object>) => {
        if (call.request.name === 'missing') return cb({ code: grpc.status.NOT_FOUND, details: 'no such name' });
        const md = new grpc.Metadata();
        md.set('x-served-by', 'node');
        call.sendMetadata(md);
        cb(null, { text: `hello ${call.request.name} ${call.metadata.get('authorization')[0] ?? ''}`, n: 1 });
      },
      Count: (call: grpc.ServerWritableStream<{ times?: number }, object>) => {
        for (let i = 1; i <= (call.request.times ?? 0); i++) call.write({ text: `#${i}`, n: i });
        call.end();
      },
      Collect: (call: grpc.ServerReadableStream<{ name?: string }, object>, cb: grpc.sendUnaryData<object>) => {
        const names: string[] = [];
        call.on('data', (m: { name?: string }) => names.push(m.name ?? ''));
        call.on('end', () => cb(null, { text: names.join(','), n: names.length }));
      },
      Chat: (call: grpc.ServerDuplexStream<{ name?: string }, object>) => {
        call.on('data', (m: { name?: string }) => call.write({ text: `re: ${m.name}` }));
        call.on('end', () => call.end());
      },
    } as unknown as grpc.UntypedServiceImplementation,
  );

  // Reflection v1: answer list_services and file_containing_symbol / file_by_filename.
  const FileProto = (protobuf as unknown as { descriptor: { FileDescriptorSet: protobuf.Type } }).descriptor.FileDescriptorSet;
  const set = FileProto.toObject((root as unknown as { toDescriptor(s: string): protobuf.Message }).toDescriptor('proto3')) as { file: object[] };
  const FileDescriptorProto = (protobuf as unknown as { descriptor: { FileDescriptorProto: protobuf.Type } }).descriptor.FileDescriptorProto;
  const fileBytes = set.file.map((f) => FileDescriptorProto.encode(FileDescriptorProto.fromObject(f)).finish());
  const reflRoot = protobuf.parse(`
syntax = "proto3"; package grpc.reflection.v1;
message ServerReflectionRequest { string host = 1; oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; } }
message ServerReflectionResponse { oneof message_response { FileDescriptorResponse file_descriptor_response = 4; ListServiceResponse list_services_response = 6; } }
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }`).root;
  const RReq = reflRoot.lookupType('grpc.reflection.v1.ServerReflectionRequest');
  const RRes = reflRoot.lookupType('grpc.reflection.v1.ServerReflectionResponse');
  server.addService(
    {
      ServerReflectionInfo: {
        path: '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
        requestStream: true,
        responseStream: true,
        requestDeserialize: (b: Buffer) => RReq.toObject(RReq.decode(b)),
        responseSerialize: (o: object) => Buffer.from(RRes.encode(RRes.fromObject(o)).finish()),
      },
    } as unknown as grpc.ServiceDefinition,
    {
      ServerReflectionInfo: (call: grpc.ServerDuplexStream<Record<string, string>, object>) => {
        call.on('data', (r: Record<string, string>) => {
          if (r.listServices !== undefined) call.write({ listServicesResponse: { service: [{ name: 'test.v1.Echo' }, { name: 'grpc.reflection.v1.ServerReflection' }] } });
          else call.write({ fileDescriptorResponse: { fileDescriptorProto: fileBytes } });
        });
        call.on('end', () => call.end());
      },
    } as unknown as grpc.UntypedServiceImplementation,
  );
  const port = await new Promise<number>((resolve, reject) => server.bindAsync(`127.0.0.1:${listenPort}`, grpc.ServerCredentials.createInsecure(), (e, p) => (e ? reject(e) : resolve(p))));
  url = `grpc://127.0.0.1:${port}`;
  return {
    url,
    protoPath,
    close: async () => {
      server.forceShutdown();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** gRPC-Web (text mode) server for test.v1.Echo Say / Count, as Envoy would expose it. Test helper. */
export async function startTestGrpcWebServer(listenPort = 0): Promise<{ url: string; proto: string; close(): Promise<void> }> {
  const { createServer } = await import('node:http');
  const root = protobuf.parse(PROTO, { keepCase: false }).root;
  root.addJSON((protobuf.common as unknown as { get(n: string): { nested: Record<string, protobuf.AnyNestedObject> } }).get('google/protobuf/timestamp.proto').nested);
  root.resolveAll();
  const Req = root.lookupType('test.v1.SayRequest');
  const Rep = root.lookupType('test.v1.SayReply');
  const frame = (flag: number, payload: Uint8Array) => {
    const b = Buffer.alloc(5 + payload.length);
    b[0] = flag;
    b.writeUInt32BE(payload.length, 1);
    Buffer.from(payload).copy(b, 5);
    return b;
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method !== 'POST' || !/grpc-web-text/.test(req.headers['content-type'] ?? '')) {
        res.writeHead(415);
        return res.end('expected application/grpc-web-text');
      }
      const body = Buffer.from(Buffer.concat(chunks).toString(), 'base64');
      const msg = Req.toObject(Req.decode(body.subarray(5, 5 + body.readUInt32BE(1)))) as { name?: string; times?: number };
      const out: Buffer[] = [];
      let status = '0';
      let message = '';
      if (req.url === '/test.v1.Echo/Say') {
        if (msg.name === 'missing') {
          status = '5';
          message = 'no such name';
        } else out.push(frame(0, Rep.encode(Rep.fromObject({ text: `web hello ${msg.name ?? ''} ${req.headers['authorization'] ?? ''}`.trim(), n: 1 })).finish()));
      } else if (req.url === '/test.v1.Echo/Count') {
        for (let i = 1; i <= (msg.times ?? 0); i++) out.push(frame(0, Rep.encode(Rep.fromObject({ text: `#${i}`, n: i })).finish()));
      } else {
        status = '12';
        message = 'unknown method';
      }
      out.push(frame(0x80, Buffer.from(`grpc-status:${status}\r\ngrpc-message:${encodeURIComponent(message)}\r\nx-web-trailer:yes\r\n`)));
      // Each frame base64-encoded separately, as streaming text-mode servers do.
      res.writeHead(200, { 'Content-Type': 'application/grpc-web-text', 'x-served-by': 'grpc-web' });
      res.end(out.map((f) => f.toString('base64')).join(''));
    });
  });
  const port = await new Promise<number>((resolve) => server.listen(listenPort, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
  return { url: `http://127.0.0.1:${port}`, proto: PROTO, close: () => new Promise((r) => server.close(() => r())) };
}
