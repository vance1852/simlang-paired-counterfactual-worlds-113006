// 证据登记册：只追加的事件日志。
// 每次观测修订生成一条 evidence 事件并重新溯因；每次试验 reply 登记所用外因、
// 动作版本、依据 basisHash 与原轨迹 traceId，供日后复核与引用关系判断。
import { readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { abduce, canonicalJson } from '../engine/scm.mjs';

export class Registry {
  constructor(file, source, model) {
    this.file = file;
    this.source = source;
    this.model = model;
    this.events = [];
    this.evidenceSeq = 0;
    this.trialSeq = 0;
  }

  static async open(file, source, model) {
    const registry = new Registry(file, source, model);
    try {
      await access(file);
      const text = await readFile(file, 'utf8');
      const stored = JSON.parse(text);
      registry.events = stored.events ?? [];
      registry.evidenceSeq = stored.evidenceSeq ?? 0;
      registry.trialSeq = stored.trialSeq ?? 0;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return registry;
  }

  async save() {
    const payload = {
      programHash: createHash('sha256').update(this.source).digest('hex'),
      evidenceSeq: this.evidenceSeq,
      trialSeq: this.trialSeq,
      events: this.events,
    };
    await writeFile(this.file, JSON.stringify(payload, null, 2) + '\n');
  }

  latestEvidence() {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      if (this.events[i].kind === 'evidence') return this.events[i];
    }
    return null;
  }

  // 登记一次观测修订。facts 支持等值、布尔与 {predicate,value} 谓词事实。
  // 修订是累积的：新事实叠加在此前全部事实上重新溯因，旧事实不会被丢弃。
  recordObservation({ device = 'trial', facts = {}, measured = {} } = {}) {
    this.evidenceSeq += 1;
    const revision = this.evidenceSeq;
    const prior = this.latestEvidence();
    const cumulativeFacts = { ...(prior?.facts ?? {}), ...clone(facts) };
    const abduction = abduce(this.model, { facts: cumulativeFacts });
    const event = {
      id: `ev-${revision}`,
      kind: 'evidence',
      device,
      revision,
      supersedes: prior?.revision ?? null,
      facts: cumulativeFacts,
      newFacts: clone(facts),
      measured: clone(measured),
      candidateExogenous: abduction.candidates.map((c) => clone(c.exogenous)),
      candidateIds: abduction.candidates.map((c) => c.id),
      at: new Date().toISOString(),
    };
    this.events.push(event);
    return { event, abduction };
  }

  // 登记一次试验回执（lab 或 compact 返回后写入）。
  recordTrial({ device, target, evidenceRevision, basisHash, requestHash, traceId, reply }) {
    this.trialSeq += 1;
    const event = {
      id: `trial-${this.trialSeq}`,
      kind: 'trial',
      device,
      target,
      evidenceRevision,
      basisHash,
      requestHash,
      traceId,
      parentTraceId: reply.parentTraceId ?? null,
      counter: reply.counter ?? null,
      counterTotal: reply.counterTotal ?? null,
      exogenous: clone(reply.exogenous),
      actionVersion: clone(reply.actionVersion),
      states: clone(reply.states),
      observations: clone(reply.observations),
      at: new Date().toISOString(),
    };
    this.events.push(event);
    return event;
  }

  evidenceAt(revision) {
    return this.events.find((e) => e.kind === 'evidence' && e.revision === revision) ?? null;
  }

  trials() {
    return this.events.filter((e) => e.kind === 'trial');
  }

  // 旧试验是否仍可复核：其外因在当前最新证据下仍可行，且规程未换。
  isReplayable(trial, latest = this.latestEvidence()) {
    if (!latest) return false;
    return latest.candidateExogenous.some((exo) => deepEqual(exo, trial.exogenous));
  }

  // 旧试验能否充当某条新干预的直接证据：同一依据（规程+干预）且同证据版本。
  supportsIntervention(trial, { basisHash, evidenceRevision }) {
    return trial.basisHash === basisHash && trial.evidenceRevision === evidenceRevision;
  }

  // 给出一个旧试验相对于当前证据的完整判定。
  assess(trial) {
    const latest = this.latestEvidence();
    const replayable = this.isReplayable(trial, latest);
    const directEvidenceFor = (basisHash) =>
      this.supportsIntervention(trial, { basisHash, evidenceRevision: latest?.revision });
    return {
      trialId: trial.id,
      evidenceRevisionAtTrial: trial.evidenceRevision,
      latestRevision: latest?.revision ?? null,
      replayable,
      sameBasis: (basisHash) => trial.basisHash === basisHash,
      directEvidenceFor,
      note: replayable
        ? '旧试验仍可按原轨迹复核，但不能充当新版干预的直接证据。'
        : '旧试验的外因已被新事实排除，只能留档，不再可复核。',
    };
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepEqual(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}
