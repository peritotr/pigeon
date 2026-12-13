import { startTestGrpcServer, startTestGrpcWebServer } from '../server/src/testing/grpcTestServer';
import { GRPC_PORT, GRPC_WEB_PORT } from './grpc-port';
import { startEchoServer } from './echo-server';

export default async function globalSetup() {
  const server = await startEchoServer();
  // gRPC test server (reflection on); its address is read by the gRPC spec.
  const grpcServer = await startTestGrpcServer(GRPC_PORT);
  const grpcWebServer = await startTestGrpcWebServer(GRPC_WEB_PORT);
  return async () => {
    await new Promise((r) => server.close(r));
    await grpcServer.close();
    await grpcWebServer.close();
  };
}
