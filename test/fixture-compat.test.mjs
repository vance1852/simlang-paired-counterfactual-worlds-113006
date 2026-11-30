import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from '../src/dsl/parser.mjs';
import { compile, abduce, pairedCounterfactuals } from '../src/engine/scm.mjs';
import { readInput } from '../input.mjs';

// 用既有 fixtures 的规程与记录做交叉核验：新引擎必须复现 records.json 的语义。
test('fixtures 规程经新引擎复现 records.json 的两个解释与配对回执', async () => {
  const { source, records } = await readInput();
  const text = source.toString('utf8').replace('observe travel = 2;', 'observe travel == 2;');
  const model = compile(parse(text));
  const abduction = abduce(model, {});
  assert.deepEqual(
    abduction.candidates.map((c) => c.exogenous),
    records.hypotheses,
  );

  const iv = model.interventions[0];
  const pairs = pairedCounterfactuals(model, abduction, iv);
  assert.deepEqual(
    pairs.map((p) => ({
      grip: p.counterfactual.exogenous.grip,
      momentum: p.counterfactual.exogenous.momentum,
      drive: 0,
      travel: p.counterfactual.states.travel,
    })),
    records.events.filter((e) => e.kind === 'reply').map((e) => ({
      grip: e.grip, momentum: e.momentum, drive: e.drive, travel: e.travel,
    })),
  );
});

test('修订事实 grip=1 后只剩高动量解释，与 records.json 的第二次观测一致', async () => {
  const { source } = await readInput();
  const text = source.toString('utf8').replace('observe travel = 2;', 'observe travel == 2;');
  const model = compile(parse(text));
  const abduction = abduce(model, { facts: { grip: 1 } });
  assert.equal(abduction.candidates.length, 1);
  assert.deepEqual(abduction.candidates[0].exogenous, { grip: 1, momentum: 2 });
});
