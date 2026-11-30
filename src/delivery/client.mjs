// 客户端：建立连接、发送信封、按换行收集回执。
import { connect } from 'node:net';
import { createFramer, envelope, requestHash } from './protocol.mjs';

export async function sendMessages(address, records, { session = 'client' } = {}) {
  const socket = connect(address);
  const framer = createFramer();
  const outbound = [];
  for (const record of records) outbound.push(JSON.stringify(envelope(record, { session })) + '\n');

  const collected = [];
  const done = new Promise((resolve, reject) => {
    socket.on('data', (chunk) => collected.push(...framer.push(chunk)));
    socket.on('error', reject);
    socket.on('end', () => {
      collected.push(...framer.flush());
      resolve(collected);
    });
  });

  socket.write(outbound.join(''));
  socket.end();
  return done;
}

export function makeRequestId(request) {
  return requestHash(request).slice(0, 16);
}
