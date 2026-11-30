// 反事实编译器：把溯因得到的候选解释编译成可投递的请求。
// shared 模式：一个共享分支包 + 一次请求，只发 lab 端。
// paired 模式：每个候选一份完全显式的配对输入，可发 compact 端；
// 遵守请求次数预算，且每份请求都带 traceId/parentTraceId 可追原轨迹。
import { randomUUID } from 'node:crypto';
import { basisHash, programHash } from '../engine/scm.mjs';
import { requestHash } from './protocol.mjs';

function normalizeIntervention(intervention) {
  if (intervention.version) {
    return { action: intervention.action, version: intervention.version };
  }
  return { action: intervention.action, inlineSource: intervention.inlineSource ?? null };
}

function commonFields({ source, program, request, evidenceRevision }) {
  return {
    type: 'request',
    requestId: null,
    traceId: randomUUID(),
    programHash: programHash(source),
    basisHash: basisHash(source, [hashableIntervention(request, program)]),
    evidenceRevision,
    horizon: program.horizon,
    intervention: normalizeIntervention(request),
  };
}

function hashableIntervention(request, program) {
  if (request.version) return { action: request.action, version: request.version, expr: null };
  if (request.inlineSource) return { action: request.action, version: null, expr: { __inlineSource__: request.inlineSource } };
  const declared = program.interventions.find((iv) => iv.action === request.action);
  return { action: request.action, version: declared?.version ?? null, expr: declared?.expr ?? null };
}

// 共享模式：注册包一条消息 + 执行请求一条消息，共 2 次写入、1 次执行请求。
export function compileShared({ source, program, abduction, request, evidenceRevision }) {
  const bundleId = `bundle-${randomUUID()}`;
  const branches = abduction.candidates.map((candidate) => ({
    branchId: candidate.id,
    parentTraceId: `evidence-${evidenceRevision}`,
    exogenous: candidate.exogenous,
  }));
  const bundle = {
    type: 'register-bundle',
    bundleId,
    basisHash: basisHash(source, [hashableIntervention(request, program)]),
    evidenceRevision,
    branches,
  };
  const trialRequest = {
    ...commonFields({ source, program, request, evidenceRevision }),
    target: 'lab',
    bundleId,
    branches: [],
  };
  trialRequest.requestId = requestHash(trialRequest).slice(0, 16);
  bundle.requestId = trialRequest.requestId;
  bundle.traceId = trialRequest.traceId;
  return {
    mode: 'shared',
    requestCount: 1,
    writes: [bundle, trialRequest],
    request: trialRequest,
    bundle,
  };
}

// 配对模式：每候选一份显式输入；requestBudget 限制请求次数，超限直接报错而不是静默截断。
export function compilePaired({ source, program, abduction, request, evidenceRevision, requestBudget }) {
  const candidates = abduction.candidates;
  if (requestBudget !== undefined && candidates.length > requestBudget) {
    throw new Error(
      `配对编译需要 ${candidates.length} 次请求，超过预算 ${requestBudget}；请收窄外因域或提高预算`,
    );
  }
  const requests = candidates.map((candidate) => {
    const trialRequest = {
      ...commonFields({ source, program, request, evidenceRevision }),
      target: 'compact',
      bundleId: null,
      branches: [{
        branchId: candidate.id,
        parentTraceId: `evidence-${evidenceRevision}`,
        exogenous: candidate.exogenous,
      }],
    };
    trialRequest.requestId = requestHash(trialRequest).slice(0, 16);
    return trialRequest;
  });
  return {
    mode: 'paired',
    requestCount: requests.length,
    writes: requests,
    requests,
  };
}

export function compileTrials(options) {
  return options.mode === 'shared'
    ? compileShared(options)
    : compilePaired(options);
}
