import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from '../src/dsl/parser.mjs';
import { compile } from '../src/engine/scm.mjs';

const toySource = `
cause grip in {0,1};
cause momentum in {1,2};
action drive = 1;
state travel = momentum + drive - grip;
observe travel = 2;
intervene drive := 0;
query pair(travel, grip), and travel <= grip;
`;

test('既有 fixtures/program.txt 的词汇可被新解析器接受', async () => {
  const source = await readFile('fixtures/program.txt', 'utf8');
  const program = parse(source);
  assert.equal(program.exogenous.length, 2);
  assert.equal(program.actions[0].name, 'drive');
  assert.equal(program.interventions[0].action, 'drive');
  assert.equal(program.queries[0].terms.length, 2);
});

test('内联干预解析为表达式 AST', () => {
  const program = parse(toySource);
  assert.ok(program.interventions[0].expr);
  assert.equal(program.interventions[0].version, undefined);
});

test('命名版本干预解析为 version 引用', () => {
  const program = parse('action drive = 0; action drive as brake = -1; intervene use drive brake;');
  assert.deepEqual(program.interventions[0], {
    kind: 'intervene', action: 'drive', version: 'brake',
  });
});

test('时序状态必须同时有 init 与 step 方程', () => {
  assert.throws(
    () => compile(parse('const horizon = 3; cause u in {0,1}; state x init = u; observe o = u for step horizon;')),
    /时序状态 x 需要同时给出/,
  );
});

test('动作缺少默认版本时报错', () => {
  assert.throws(
    () => compile(parse('action drive as brake = 0; state x = 1; observe o = x;')),
    /缺少默认版本/,
  );
});

test('区间外因按 grid 枚举', () => {
  const model = compile(parse('cause u in 0..1 grid 4; state x = u; observe o = x;'));
  assert.deepEqual(model.exogenous[0].values, [0, 0.25, 0.5, 0.75, 1]);
});

test('kebab-case 名称与注释不影响解析', () => {
  const program = parse('# 注释\nscenario demo-car; // 行尾\nstate x = 1; observe o = x;');
  assert.equal(program.scenario, 'demo-car');
});
