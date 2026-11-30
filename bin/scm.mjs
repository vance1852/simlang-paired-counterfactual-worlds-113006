#!/usr/bin/env node
// 场景因果工具的统一命令行入口。
import {
  run, pairedCounterfactuals, basisHash, abduce,
} from '../src/engine/scm.mjs';
import { parse } from '../src/dsl/parser.mjs';
import { createEndpoint } from '../src/delivery/server.mjs';
import { sendMessages } from '../src/delivery/client.mjs';
import { compileTrials } from '../src/delivery/compiler.mjs';
import {
  loadProgram, openRegistry, parseFactArgs, print, parseArgs, selectIntervention,
} from '../src/cli/util.mjs';

const PREDICATES = {
  '>=': (a, b) => a >= b,
  '<=': (a, b) => a <= b,
  '>': (a, b) => a > b,
  '<': (a, b) => a < b,
  '==': (a, b) => a === b,
  '!=': (a, b) => a !== b,
};

function matchFact(actual, expected) {
  if (typeof expected === 'object' && expected !== null && 'predicate' in expected) {
    return PREDICATES[expected.predicate](actual, expected.value);
  }
  return actual === expected;
}

function lookup(result, name) {
  if (name in result.observations) return result.observations[name];
  if (name in result.exogenous) return result.exogenous[name];
  if (name in result.states) {
    const value = result.states[name];
    return Array.isArray(value) ? value.at(-1) : value;
  }
  throw new Error(`名称 ${name} 未声明`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, programPath, ...rest] = positional;
  if (!command || flags.help) return usage();
  const { source, program, model } = await loadProgram(
    programPath ?? 'scenarios/ramp-car.program.txt',
  );

  switch (command) {
    case 'simulate':
      return cmdSimulate(model, rest);
    case 'observe':
      return cmdObserve(programPath, source, model, rest, flags);
    case 'abduce':
      return cmdAbduce(model, rest);
    case 'counterfactual':
      return cmdCounterfactual(source, model, program, rest, flags);
    case 'compile':
      return cmdCompile(source, model, program, rest, flags);
    case 'serve':
      return cmdServe(source, model, flags);
    case 'deliver':
      return cmdDeliver(programPath, source, model, program, rest, flags);
    case 'verify':
      return cmdVerify(programPath, source, model, rest, flags);
    case 'explain':
      return cmdExplain(model, program, rest, flags);
    default:
      throw new Error(`未知子命令 ${command}`);
  }
}

function cmdSimulate(model, rest) {
  const facts = parseFactArgs(rest);
  const exogenous = {};
  for (const { name } of model.exogenous) {
    if (!(name in facts)) throw new Error(`simulate 需要显式外因 ${name}=值`);
    exogenous[name] = facts[name];
  }
  print(run(model, { exogenous }));
}

async function cmdObserve(programPath, source, model, rest, flags) {
  const facts = parseFactArgs(rest);
  const registry = await openRegistry(programPath, source, model, flags.registry);
  const { event, abduction: result } = registry.recordObservation({
    device: flags.device ?? 'trial',
    facts,
    measured: flags.measure ? JSON.parse(flags.measure) : {},
  });
  await registry.save();
  print({
    evidence: {
      revision: event.revision,
      facts: event.facts,
      candidateTotal: result.candidates.length,
      candidateIds: event.candidateIds,
      candidateExogenous: event.candidateExogenous,
    },
    registryFile: registry.file,
  });
}

function cmdAbduce(model, rest) {
  const facts = parseFactArgs(rest);
  const result = abduce(model, { facts });
  print({
    facts,
    candidateTotal: result.candidates.length,
    candidates: result.candidates.map((c) => ({
      id: c.id,
      exogenous: c.exogenous,
      observations: c.observations,
    })),
  });
}

function interventionRequest(intervention) {
  if (intervention.expr) {
    return { action: intervention.action, expr: intervention.expr };
  }
  if (intervention.inlineSource) {
    const expr = parse(`observe __inline__ = ${intervention.inlineSource};`).observations[0].expr;
    return { action: intervention.action, expr };
  }
  return { action: intervention.action, version: intervention.version };
}

function cmdCounterfactual(source, model, program, rest, flags) {
  const facts = parseFactArgs(rest);
  const intervention = selectIntervention(program, flags);
  const abduction = abduce(model, { facts });
  const pairs = pairedCounterfactuals(model, abduction, interventionRequest(intervention));
  print({
    intervention,
    basisHash: basisHash(source, program.interventions),
    pairs: pairs.map(({ explanation, counterfactual: cf }) => ({
      candidateId: explanation.id,
      exogenous: explanation.exogenous,
      actionVersion: cf.actionVersion,
      observations: cf.observations,
      states: cf.states,
    })),
  });
}

function cmdCompile(source, model, program, rest, flags) {
  const facts = parseFactArgs(rest);
  const intervention = selectIntervention(program, flags);
  const mode = flags.mode ?? 'paired';
  const evidenceRevision = Number(flags.revision ?? 1);
  const abduction = abduce(model, { facts });
  const result = compileTrials({
    source,
    program,
    abduction,
    request: intervention,
    evidenceRevision,
    mode,
    requestBudget: flags.budget ? Number(flags.budget) : undefined,
  });
  print(result);
}

async function cmdServe(source, model, flags) {
  const target = flags.target ?? 'lab';
  const endpoint = createEndpoint({
    source,
    model,
    target,
    allowShared: target === 'lab',
    logger: (line) => process.stderr.write(JSON.stringify(line) + '\n'),
  });
  const address = await endpoint.listen(flags.port ? Number(flags.port) : 0);
  process.stdout.write(JSON.stringify({ target, address, ready: true }) + '\n');
  const shutdown = async () => {
    await endpoint.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function cmdDeliver(programPath, source, model, program, rest, flags) {
  const facts = parseFactArgs(rest);
  const intervention = selectIntervention(program, flags);
  const mode = flags.mode ?? 'paired';
  const registry = await openRegistry(programPath, source, model, flags.registry);
  const evidenceRevision = Number(flags.revision ?? registry.latestEvidence()?.revision ?? 1);
  const abduction = abduce(model, { facts });
  const compiled = compileTrials({
    source,
    program,
    abduction,
    request: intervention,
    evidenceRevision,
    mode,
    requestBudget: flags.budget ? Number(flags.budget) : undefined,
  });
  if (!flags.endpoint) throw new Error('deliver 需要 --endpoint host:port');
  const [host, portText] = flags.endpoint.split(':');
  const responses = await sendMessages({ host, port: Number(portText) }, compiled.writes);

  for (const message of responses) {
    const record = message.record;
    if (record.type === 'replies') {
      for (const reply of record.replies) {
        registry.recordTrial({
          device: reply.target,
          target: reply.target,
          evidenceRevision,
          basisHash: reply.basisHash,
          requestHash: record.requestId,
          traceId: record.traceId,
          reply,
        });
      }
    }
  }
  await registry.save();
  print({ mode, requestCount: compiled.requestCount, responses, registryFile: registry.file });
}

async function cmdVerify(programPath, source, model, rest, flags) {
  const registry = await openRegistry(programPath, source, model, flags.registry);
  let targetBasis = null;
  if (flags.action) {
    const intervention = selectIntervention(model.raw, flags);
    const hashable = intervention.inlineSource
      ? { action: intervention.action, version: null, expr: { __inlineSource__: intervention.inlineSource } }
      : { action: intervention.action, version: intervention.version ?? null, expr: intervention.expr ?? null };
    targetBasis = basisHash(source, [hashable]);
  }
  const assessment = registry.trials().map((trial) => {
    const a = registry.assess(trial);
    return {
      trialId: a.trialId,
      device: trial.device,
      evidenceRevisionAtTrial: a.evidenceRevisionAtTrial,
      latestRevision: a.latestRevision,
      replayable: a.replayable,
      sameBasis: targetBasis ? a.sameBasis(targetBasis) : null,
      directEvidence: targetBasis ? a.directEvidenceFor(targetBasis) : null,
      note: a.note,
    };
  });
  print({
    latestRevision: registry.latestEvidence()?.revision ?? null,
    trialTotal: registry.trials().length,
    assessment,
  });
}

function cmdExplain(model, program, rest, flags) {
  const facts = parseFactArgs(rest.filter((token) => !token.startsWith('~')));
  const outcomeFacts = parseFactArgs(
    rest.filter((token) => token.startsWith('~')).map((token) => token.slice(1)),
  );
  const intervention = selectIntervention(program, flags);
  const abduction = abduce(model, { facts });
  const pairs = pairedCounterfactuals(model, abduction, interventionRequest(intervention));
  const matched = [];
  for (const { explanation, counterfactual: cf } of pairs) {
    const hits = Object.entries(outcomeFacts).every(
      ([name, expected]) => matchFact(lookup(cf, name), expected),
    );
    if (hits) {
      matched.push({ candidateId: explanation.id, exogenous: explanation.exogenous, observations: cf.observations });
    }
  }
  print({
    intervention,
    outcomeFacts,
    matchedExplanations: matched,
    totalExplanations: pairs.length,
  });
}

function usage() {
  process.stdout.write(`用法: node bin/scm.mjs <子命令> <规程文件> [参数]
  simulate        用显式外因跑一趟事实世界
  observe         登记一次观测修订并溯因（写入登记册）
  abduce          只做溯因，打印可行解释
  counterfactual  对每个可行解释执行同一干预，打印配对结果
  compile         编译投递请求（--mode shared|paired，--budget N）
  serve           启动端（--target lab|compact [--port]）
  deliver         编译并投递到运行中的端，回执写入登记册（--endpoint host:port）
  verify          复核旧试验并判断能否作新干预证据（可选 --action/--version）
  explain         查反事实结果在哪组旧解释下发生（结果事实以 ~ 前缀）
事实参数: name=value | name=true | name:>=:15
`);
}

main().catch((error) => {
  process.stderr.write(`错误: ${error.message}\n`);
  process.exit(1);
});
