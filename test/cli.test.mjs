import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const CLI = ['bin/scm.mjs'];

test('CLI simulate 返回显式外因下的完整可读状态', async () => {
  const { stdout } = await exec(process.execPath, [...CLI, 'simulate', 'scenarios/ramp-car.program.txt', 'mu=0.1', 'v0=1']);
  const result = JSON.parse(stdout);
  assert.equal(result.observations.stopStep, 19);
  assert.equal(result.actionVersion.drive.version, 'default');
  assert.equal(result.states.v.length, result.horizon);
});

test('CLI 未知子命令以非零状态退出', async () => {
  await assert.rejects(
    exec(process.execPath, [...CLI, 'nope', 'scenarios/ramp-car.program.txt']),
    (error) => error.code === 1 && /未知子命令/.test(error.stderr),
  );
});

test('CLI 缺少外因参数时报错而不是静默取默认值', async () => {
  await assert.rejects(
    exec(process.execPath, [...CLI, 'simulate', 'scenarios/ramp-car.program.txt', 'mu=0.1']),
    /需要显式外因 v0/,
  );
});
