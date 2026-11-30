// 两个端的 TCP 服务：内部用 NDJSON 信封通信，分片边界无消息含义。
import { createServer } from 'node:net';
import { once } from 'node:events';
import { createFramer } from './protocol.mjs';
import { handleMessage, SharedBundleStore } from './executor.mjs';

export function createEndpoint({ source, model, target, allowShared, logger = () => {} }) {
  const bundleStore = new SharedBundleStore();
  const context = { source, model, bundleStore, allowShared, target };

  const server = createServer((socket) => {
    const framer = createFramer();
    socket.on('data', (chunk) => {
      for (const message of framer.push(chunk)) {
        for (const outbound of handleMessage(message, context)) {
          socket.write(JSON.stringify(outbound) + '\n');
        }
        logger({ target, inbound: message.record?.type ?? 'message' });
      }
    });
    socket.on('end', () => {
      for (const message of framer.flush()) {
        for (const outbound of handleMessage(message, context)) {
          socket.write(JSON.stringify(outbound) + '\n');
        }
      }
    });
    socket.on('error', (error) => logger({ target, error: error.message }));
  });

  return {
    target,
    allowShared,
    async listen(port = 0, host = '127.0.0.1') {
      server.listen({ host, port });
      await once(server, 'listening');
      return server.address();
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
    server,
  };
}
