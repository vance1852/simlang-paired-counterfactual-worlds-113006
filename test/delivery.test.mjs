import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { parse } from '../src/dsl/parser.mjs';
import { compile, abduce, programHash, basisHash } from '../src/engine/scm.mjs';
import { createEndpoint } from '../src/delivery/server.mjs';
import { sendMessages } from '../src/delivery/client.mjs';
import { compileTrials } from '../src/delivery/compiler.mjs';
import { createFramer } from '../src/delivery/protocol.mjs';

async function withEndpoints(fn) {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const lab = createEndpoint({ source, model, target: 'lab', allowShared: true });
  const compact = createEndpoint({ source, model, target: 'compact', allowShared: false });
  const labAddr = await lab.listen(0);
  const compactAddr = await compact.listen(0);
  try {
    await fn({ source, model, labAddr, compactAddr });
  } finally {
    await lab.close();
    await compact.close();
  }
}

test('lab 接受具名共享分支包，一次请求返回全部配对结果', async () => {
  await withEndpoints(async ({ source, model, labAddr }) => {
    const abduction = abduce(model, { facts: { lateStop: true } });
    const compiled = compileTrials({
      source,
      program: model.raw,
      abduction,
      request: { action: 'drive', version: 'brake' },
      evidenceRevision: 1,
      mode: 'shared',
    });
    assert.equal(compiled.requestCount, 1);
    const responses = await sendMessages(labAddr, compiled.writes);
    const types = responses.map((m) => m.record.type);
    assert.deepEqual(types, ['bundle-registered', 'replies']);
    const replies = responses[1].record.replies;
    assert.equal(replies.length, 3);
    // 回执必须带回实际使用的外因与动作版本
    for (const reply of replies) {
      assert.ok(reply.exogenous.mu !== undefined && reply.exogenous.v0 !== undefined);
      assert.equal(reply.actionVersion.drive.version, 'brake');
      assert.equal(reply.basisHash, compiled.request.basisHash);
      assert.equal(reply.parentTraceId, 'evidence-1');
    }
  });
});

test('compact 拒绝具名共享外因，只执行显式确定场景', async () => {
  await withEndpoints(async ({ source, model, compactAddr }) => {
    const abduction = abduce(model, { facts: { lateStop: true } });
    const shared = compileTrials({
      source, program: model.raw, abduction,
      request: { action: 'drive', version: 'brake' },
      evidenceRevision: 1, mode: 'shared',
    });
    const refused = await sendMessages(compactAddr, shared.writes);
    assert.equal(refused[0].record.errorType, 'SHARED_REFUSED');
    assert.equal(refused[1].record.errorType, 'SHARED_REFUSED');

    const paired = compileTrials({
      source, program: model.raw, abduction,
      request: { action: 'drive', version: 'brake' },
      evidenceRevision: 1, mode: 'paired', requestBudget: 3,
    });
    assert.equal(paired.requestCount, 3);
    const ok = await sendMessages(compactAddr, paired.writes);
    assert.equal(ok.length, 3);
    assert.ok(ok.every((m) => m.record.type === 'replies'));
  });
});

test('请求预算超限时编译失败而不是静默截断', async () => {
  await withEndpoints(async ({ source, model }) => {
    const abduction = abduce(model, { facts: {} });
    assert.throws(() => compileTrials({
      source, program: model.raw, abduction,
      request: { action: 'drive', version: 'brake' },
      evidenceRevision: 1, mode: 'paired', requestBudget: 2,
    }), /超过预算 2/);
  });
});

test('programHash 不匹配的请求被端拒绝', async () => {
  await withEndpoints(async ({ source, model, compactAddr }) => {
    const abduction = abduce(model, { facts: { lateStop: true } });
    const paired = compileTrials({
      source, program: model.raw, abduction,
      request: { action: 'drive', version: 'brake' },
      evidenceRevision: 1, mode: 'paired',
    });
    paired.requests[0].programHash = 'deadbeef';
    const responses = await sendMessages(compactAddr, [paired.requests[0]]);
    assert.equal(responses[0].record.errorType, 'EXECUTION_FAILED');
    assert.match(responses[0].record.message, /programHash/);
  });
});

test('basisHash 被篡改时端按规程重算并拒绝', async () => {
  await withEndpoints(async ({ source, model, compactAddr }) => {
    const abduction = abduce(model, { facts: { lateStop: true } });
    const paired = compileTrials({
      source, program: model.raw, abduction,
      request: { action: 'drive', version: 'brake' },
      evidenceRevision: 1, mode: 'paired',
    });
    paired.requests[0].basisHash = '0'.repeat(64);
    const responses = await sendMessages(compactAddr, [paired.requests[0]]);
    assert.match(responses[0].record.message, /basisHash/);
  });
});

test('NDJSON 分片重组：任意切点都得到同样的消息序列', async () => {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const abduction = abduce(model, { facts: { lateStop: true } });
  const paired = compileTrials({
    source, program: model.raw, abduction,
    request: { action: 'drive', version: 'brake' },
    evidenceRevision: 1, mode: 'paired',
  });
  const bytes = Buffer.from(paired.writes.map((r) => JSON.stringify({ channel: 'trials', session: 't', record: r }) + '\n').join(''));
  const whole = createFramer();
  const wholeMessages = whole.push(bytes);
  for (const cut of [1, 3, 7, 13, 64]) {
    const framer = createFramer();
    const got = [];
    for (let i = 0; i < bytes.length; i += cut) got.push(...framer.push(bytes.subarray(i, i + cut)));
    got.push(...framer.flush());
    assert.equal(got.length, wholeMessages.length);
    assert.deepEqual(got, wholeMessages);
  }
});

test('内联干预在端上重新解析且 basisHash 一致', async () => {
  await withEndpoints(async ({ source, model, compactAddr }) => {
    const abduction = abduce(model, { facts: { lateStop: true } });
    const compiled = compileTrials({
      source, program: model.raw, abduction,
      request: { action: 'drive', inlineSource: '0' },
      evidenceRevision: 1, mode: 'paired', requestBudget: 3,
    });
    const responses = await sendMessages(compactAddr, compiled.writes);
    assert.ok(responses.every((m) => m.record.type === 'replies'));
    const reply = responses[0].record.replies[0];
    assert.equal(reply.actionVersion.drive.kind, 'inline');
    assert.equal(programHash(source), compiled.requests[0].programHash);
    assert.equal(
      reply.basisHash,
      basisHash(source, [{ action: 'drive', version: null, expr: { __inlineSource__: '0' } }]),
    );
  });
});
