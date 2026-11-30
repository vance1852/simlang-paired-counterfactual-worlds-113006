// 端上执行器：把请求里的分支编译成运行覆盖项并执行反事实。
// 安全约定：compact 端只接受显式数值的外因，拒绝具名共享引用；
// lab 端可接受 bundleId 指向预先注册的共享分支包。
import { parse } from '../dsl/parser.mjs';
import { compile, counterfactual, programHash, basisHash } from '../engine/scm.mjs';
import { errorRecord } from './protocol.mjs';

function hashableFromRequest(request, program) {
  const iv = request.intervention;
  if (iv.version) return { action: iv.action, version: iv.version, expr: null };
  if (iv.inlineSource) return { action: iv.action, version: null, expr: { __inlineSource__: iv.inlineSource } };
  const declared = program.interventions.find((item) => item.action === iv.action);
  return { action: iv.action, version: declared?.version ?? null, expr: declared?.expr ?? null };
}

export class SharedBundleStore {
  constructor() {
    this.bundles = new Map();
  }

  register(bundle) {
    if (!bundle?.bundleId || !Array.isArray(bundle.branches)) {
      throw new Error('共享分支包需要 bundleId 与 branches');
    }
    this.bundles.set(bundle.bundleId, bundle);
    return bundle;
  }

  get(bundleId) {
    const bundle = this.bundles.get(bundleId);
    if (!bundle) throw Object.assign(new Error(`未知共享分支包 ${bundleId}`), { code: 'UNKNOWN_BUNDLE' });
    return bundle;
  }
}

function buildIntervention(program, request) {
  const declared = program.interventions.find(
    (iv) => iv.action === request.intervention.action,
  );
  if (request.intervention.version) {
    return {
      action: request.intervention.action,
      version: request.intervention.version,
      expr: null,
    };
  }
  if (request.intervention.inlineSource) {
    // 内联干预源码在端上重新解析成 AST，端不接受调用方直接传入的 AST
    const expr = parseExpression(request.intervention.inlineSource);
    return { action: request.intervention.action, version: null, expr };
  }
  if (declared?.expr) {
    return { action: declared.action, version: null, expr: declared.expr };
  }
  throw new Error('干预缺少命名版本或内联方程');
}

function parseExpression(source) {
  // 复用完整 parser：包成一条 observe 语句取其表达式
  const program = parse(`observe __inline__ = ${source};`);
  return program.observations[0].expr;
}

function resolveBranches(request, bundleStore, allowShared) {
  const branches = [];
  if (request.bundleId) {
    if (!allowShared) {
      throw Object.assign(
        new Error('compact 端只执行显式确定场景，拒绝具名共享外因 bundleId'),
        { code: 'SHARED_REFUSED' },
      );
    }
    const bundle = bundleStore.get(request.bundleId);
    for (const branch of bundle.branches) branches.push(branch);
  }
  for (const branch of request.branches ?? []) branches.push(branch);
  if (!branches.length) throw new Error('请求没有可执行分支');
  return branches;
}

function assertConcreteExogenous(exogenous, model) {
  for (const { name } of model.exogenous) {
    const value = exogenous[name];
    if (value === undefined) throw new Error(`分支缺少显式外因 ${name}`);
    if (typeof value !== 'number' || Number.isNaN(value)) {
      throw new Error(`compact 端要求外因 ${name} 是确定数值，实际为 ${JSON.stringify(value)}`);
    }
  }
}

// 执行一个请求。allowShared=true 对应 lab 端，false 对应 compact 端。
export function executeRequest(request, { source, model, bundleStore, allowShared, target }) {
  const requestProgram = model ?? compile(parse(source));
  if (programHash(source) !== request.programHash) {
    throw new Error('请求 programHash 与端上规程不一致，拒绝执行');
  }
  const branches = resolveBranches(request, bundleStore, allowShared);
  const intervention = buildIntervention(requestProgram, request);
  const expectedBasis = basisHash(source, [hashableFromRequest(request, requestProgram)]);
  if (request.basisHash !== expectedBasis) {
    throw new Error('请求 basisHash 与端上按规程重算结果不一致，拒绝执行');
  }
  const replies = [];

  branches.forEach((branch, index) => {
    if (!allowShared) assertConcreteExogenous(branch.exogenous, requestProgram);
    const candidate = { id: branch.branchId ?? `b${index + 1}`, exogenous: branch.exogenous };
    const result = counterfactual(requestProgram, candidate, intervention, {
      horizon: request.horizon ?? requestProgram.horizon,
    });
    replies.push({
      type: 'reply',
      target,
      requestId: request.requestId,
      traceId: request.traceId,
      parentTraceId: branch.parentTraceId ?? null,
      counter: index + 1,
      counterTotal: branches.length,
      branchId: candidate.id,
      evidenceRevision: request.evidenceRevision,
      basisHash: request.basisHash,
      exogenous: result.exogenous,
      actionVersion: result.actionVersion,
      states: result.states,
      observations: result.observations,
      horizon: result.horizon,
    });
  });

  return {
    type: 'replies',
    target,
    requestId: request.requestId,
    traceId: request.traceId,
    basisHash: request.basisHash,
    counterTotal: branches.length,
    replies,
  };
}

export function handleMessage(message, context) {
  const { channel, session, record } = message;
  if (channel !== 'trials') {
    return [{ ...envelopeError('BAD_CHANNEL', `未知 channel ${channel}`, record), session }];
  }
  try {
    if (record.type === 'register-bundle') {
      if (!context.allowShared) {
        return [wrap(errorRecord({ type: 'SHARED_REFUSED', message: 'compact 端不接受共享分支包', requestId: record.requestId, traceId: record.traceId }), session)];
      }
      context.bundleStore.register(record.bundle ?? record);
      const bundle = record.bundle ?? record;
      return [wrap({
        type: 'bundle-registered',
        requestId: record.requestId,
        traceId: record.traceId,
        bundleId: bundle.bundleId,
        branchTotal: bundle.branches.length,
      }, session)];
    }
    if (record.type === 'request') {
      const result = executeRequest(record, context);
      return [wrap(result, session)];
    }
    return [wrap(errorRecord({ type: 'BAD_REQUEST', message: `未知记录类型 ${record.type}`, requestId: record.requestId, traceId: record.traceId }), session)];
  } catch (error) {
    return [wrap(errorRecord({
      type: error.code ?? 'EXECUTION_FAILED',
      message: error.message,
      requestId: record.requestId,
      traceId: record.traceId,
    }), session)];
  }
}

function envelopeError(type, message, record = {}) {
  return errorRecord({ type, message, requestId: record.requestId, traceId: record.traceId });
}

function wrap(record, session) {
  return { channel: 'trials', session, record };
}

export { basisHash };
