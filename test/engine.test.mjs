import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from '../src/dsl/parser.mjs';
import {
  compile, run, abduce, counterfactual, pairedCounterfactuals, basisHash, runQuery,
} from '../src/engine/scm.mjs';

// 与 fixtures/records.json 同构的小世界
const toySource = `
cause grip in {0,1};
cause momentum in {1,2};
action drive = 1;
state travel = momentum + drive - grip;
observe travel == 2;
intervene drive := 0;
query pair(travel, grip), and travel <= grip;
`;

function toyModel() {
  return compile(parse(toySource));
}

test('溯因保留两个符合观测的解释，不挑唯一答案', () => {
  const result = abduce(toyModel(), { facts: { travel: 2 } });
  assert.equal(result.candidates.length, 2);
  assert.deepEqual(result.candidates.map((c) => c.exogenous), [
    { grip: 0, momentum: 1 },
    { grip: 1, momentum: 2 },
  ]);
});

test('干预只替换被点名动作方程，外因原样保留', () => {
  const model = toyModel();
  const result = abduce(model, { facts: { travel: 2 } });
  const iv = model.interventions[0];
  const pairs = pairedCounterfactuals(model, result, iv);
  for (const { explanation, counterfactual: cf } of pairs) {
    assert.deepEqual(cf.exogenous, explanation.exogenous);
    assert.equal(cf.actionVersion.drive.kind, 'inline');
    assert.equal(cf.states.travel, explanation.exogenous.momentum - explanation.exogenous.grip);
  }
  // records.json 中两解释在 drive=0 下 travel 都为 1
  assert.deepEqual(pairs.map((p) => p.counterfactual.states.travel), [1, 1]);
});

test('两个解释在另一查询下给不同断言（travel <= grip）', () => {
  const model = toyModel();
  const result = abduce(model, { facts: { travel: 2 } });
  const iv = model.interventions[0];
  const answers = result.candidates.map((candidate) => {
    const cf = counterfactual(model, candidate, iv);
    return runQuery(model, cf, model.queries[0]).holds;
  });
  assert.deepEqual(answers, [false, true]);
});

test('谓词事实支持阈值型观测', async () => {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const result = abduce(model, { facts: { stopStep: { predicate: '>=', value: 15 } } });
  assert.equal(result.candidates.length, 3);
  const mus = new Set(result.candidates.map((c) => c.exogenous.mu));
  assert.deepEqual([...mus].sort(), [0.1, 0.21]);
});

test('模型车两族解释在刹车干预下给不同停车步号', async () => {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const result = abduce(model, { facts: { lateStop: true } });
  const iv = model.interventions[0];
  assert.equal(iv.version, 'brake');
  const pairs = pairedCounterfactuals(model, result, iv);
  const stopSteps = pairs.map((p) => p.counterfactual.observations.stopStep).sort((a, b) => a - b);
  assert.deepEqual(stopSteps, [2, 2, 4]);
  // 高初速度低阻力世界停得最晚
  const highInitial = pairs.find((p) => p.explanation.exogenous.v0 === 2 && p.explanation.exogenous.mu === 0.1);
  assert.equal(highInitial.counterfactual.observations.stopStep, 4);
});

test('追加事实 mu=0.21 只保留高初速度族的一个解释', async () => {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const result = abduce(model, { facts: { lateStop: true, mu: 0.21 } });
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.candidates[0].exogenous, { mu: 0.21, v0: 2 });
});

test('动作方程对同次作用状态的依赖按步重新求值', async () => {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const model = compile(parse(source));
  const fact = run(model, { exogenous: { mu: 0.1, v0: 1 } });
  const cf = counterfactual(model, { id: 'h1', exogenous: { mu: 0.1, v0: 1 } }, model.interventions[0]);
  assert.ok(cf.states.v[1] < fact.states.v[1]);
  assert.equal(cf.observations.stopStep, 2);
});

test('basisHash 随动作版本变化，不随外因变化', async () => {
  const source = await readFile('scenarios/ramp-car.program.txt', 'utf8');
  const program = parse(source);
  const brake = basisHash(source, [{ action: 'drive', version: 'brake', expr: null }]);
  const soft = basisHash(source, [{ action: 'drive', version: 'softbrake', expr: null }]);
  assert.notEqual(brake, soft);
  const brakeAgain = basisHash(source, [{ action: 'drive', version: 'brake', expr: null }]);
  assert.equal(brake, brakeAgain);
});
