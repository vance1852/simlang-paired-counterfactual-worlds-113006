import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { parse } from '../src/dsl/parser.mjs';
import { compile, basisHash } from '../src/engine/scm.mjs';
import { Registry } from '../src/evidence/registry.mjs';

async function freshRegistry() {
  const dir = await mkdtemp(join(tmpdir(), 'scm-registry-'));
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const registry = await Registry.open(join(dir, 'registry.json'), source, model);
  return { dir, source, model, registry };
}

test('观测修订累积事实，候选集只缩不扩', async () => {
  const { dir, model, registry } = await freshRegistry();
  try {
    const first = registry.recordObservation({ facts: { lateStop: true } });
    assert.equal(first.abduction.candidates.length, 3);
    const second = registry.recordObservation({ facts: { mu: 0.21 } });
    assert.equal(second.abduction.candidates.length, 1);
    assert.deepEqual(second.event.facts, { lateStop: true, mu: 0.21 });
    assert.equal(second.event.newFacts.mu, 0.21);
    await registry.save();
    const reopened = await Registry.open(registry.file, registry.source, model);
    assert.equal(reopened.events.length, 2);
    assert.equal(reopened.latestEvidence().revision, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('旧试验可复核性随证据修订变化，但仍不能作新版干预的直接证据', async () => {
  const { dir, model, registry, source } = await freshRegistry();
  try {
    registry.recordObservation({ facts: { lateStop: true } });
    const brakeBasis = basisHash(source, [{ action: 'drive', version: 'brake', expr: null }]);
    const softBasis = basisHash(source, [{ action: 'drive', version: 'softbrake', expr: null }]);

    const trial = registry.recordTrial({
      device: 'compact',
      target: 'compact',
      evidenceRevision: 1,
      basisHash: brakeBasis,
      requestHash: 'req-1',
      traceId: 'trace-1',
      reply: {
        counter: 1,
        counterTotal: 1,
        exogenous: { mu: 0.1, v0: 1 },
        actionVersion: { drive: { kind: 'version', version: 'brake' } },
        states: {},
        observations: { stopStep: 2 },
      },
    });

    // 修订到 mu=0.21：mu=0.1 的旧外因被排除，试验不可复核
    registry.recordObservation({ facts: { mu: 0.21 } });
    const assessment = registry.assess(trial);
    assert.equal(assessment.replayable, false);
    assert.equal(assessment.directEvidenceFor(brakeBasis), false);

    // 换成不排除该外因的修订
    const registry2 = await Registry.open(join(dir, 'r2.json'), source, model);
    registry2.recordObservation({ facts: { lateStop: true } });
    const trial2 = registry2.recordTrial({
      device: 'lab', target: 'lab', evidenceRevision: 1, basisHash: brakeBasis,
      requestHash: 'req-2', traceId: 'trace-2',
      reply: {
        counter: 1, counterTotal: 1,
        exogenous: { mu: 0.1, v0: 1 },
        actionVersion: { drive: { kind: 'version', version: 'brake' } },
        states: {}, observations: {},
      },
    });
    registry2.recordObservation({ facts: { v0: 1 } });
    const stillReplayable = registry2.assess(trial2);
    assert.equal(stillReplayable.replayable, true);
    // 同依据但证据版本不同 → 不能当新干预的直接证据
    assert.equal(stillReplayable.directEvidenceFor(brakeBasis), false);
    // 换动作版本 → 依据也不同
    assert.equal(stillReplayable.sameBasis(softBasis), false);
    assert.equal(stillReplayable.sameBasis(brakeBasis), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
