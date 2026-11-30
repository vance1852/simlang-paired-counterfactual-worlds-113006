// 线协议：换行分隔 JSON（NDJSON）。与既有 wire.json 回环资料同构：
// {channel, session, record}
// 分片边界没有消息含义，服务端按换行重组。
import { createHash } from 'node:crypto';
import { canonicalJson } from '../engine/scm.mjs';

export function envelope(record, { channel = 'trials', session = 'client' } = {}) {
  return { channel, session, record };
}

export function createFramer() {
  let buffer = '';
  const messages = [];
  return {
    push(chunk) {
      buffer += chunk.toString('utf8');
      let cut;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (line) messages.push(JSON.parse(line));
      }
      return messages.splice(0, messages.length);
    },
    flush() {
      const line = buffer.trim();
      buffer = '';
      if (!line) return [];
      return [JSON.parse(line)];
    },
  };
}

export function requestHash(request) {
  return createHash('sha256').update(canonicalJson(request)).digest('hex');
}

export function errorRecord({ type, message, requestId, traceId }) {
  return {
    type: 'scm-error',
    requestId: requestId ?? null,
    traceId: traceId ?? null,
    errorType: type,
    message,
  };
}
