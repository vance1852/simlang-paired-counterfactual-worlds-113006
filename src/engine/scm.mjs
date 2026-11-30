// 结构因果模型引擎：编译规程、枚举有界外因、事实运行、溯因（abduction）
// 与反事实（intervention 只替换被点名动作方程，外因原样保留）。
import { createHash } from 'node:crypto';
import { evalNode, evalPredicate, EPS, BUILTINS } from './eval.mjs';

function unique(names, kind) {
  const seen = new Set();
  for (const name of names) {
    if (seen.has(name)) throw new Error(`${kind} 名称重复: ${name}`);
    seen.add(name);
  }
}

export function compile(program) {
  const exogenousNames = program.exogenous.map((c) => c.name);
  const constNames = program.constants.map((c) => c.name);
  unique(exogenousNames, '外因 cause');
  unique(constNames, '常量 const');

  // 时序状态由同名的 init 方程与 step 方程成对组成，这里合并校验
  const stateByName = new Map();
  for (const stmt of program.states) {
    if (!stateByName.has(stmt.name)) stateByName.set(stmt.name, []);
    stateByName.get(stmt.name).push(stmt);
  }
  const mergedStates = [];
  for (const [name, stmts] of stateByName) {
    const scalar = stmts.filter((s) => !s.timed);
    const inits = stmts.filter((s) => s.timed && s.init !== undefined);
    const steps = stmts.filter((s) => s.timed && s.expr !== undefined);
    if (scalar.length > 1) throw new Error(`状态 ${name} 的单轮方程重复`);
    if (scalar.length && (inits.length || steps.length)) {
      throw new Error(`状态 ${name} 不能同时是单轮状态和时序状态`);
    }
    if (scalar.length) {
      mergedStates.push(scalar[0]);
      continue;
    }
    if (inits.length > 1) throw new Error(`状态 ${name} 的 init 方程重复`);
    if (steps.length > 1) throw new Error(`状态 ${name} 的时序递推方程重复`);
    if (!inits.length || !steps.length) {
      throw new Error(`时序状态 ${name} 需要同时给出 init 方程和 [step] 递推方程`);
    }
    mergedStates.push({ kind: 'state', name, timed: true, init: inits[0].init, expr: steps[0].expr });
  }

  // 常量先行，窗口等静态表达式需要它
  const constantScope = {};
  const constants = new Map();
  for (const stmt of program.constants) {
    const value = evalNode(stmt.expr, { ...BUILTINS, ...constantScope });
    constants.set(stmt.name, value);
    constantScope[stmt.name] = value;
  }

  // 观测窗口决定时序长度
  let horizon = null;
  for (const obs of program.observations) {
    if (obs.window) {
      const value = evalNode(obs.window, constantScope);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`观测 ${obs.name} 的窗口必须是正整数步`);
      }
      horizon = horizon === null ? value : Math.max(horizon, value);
    }
  }
  if (program.states.some((s) => s.timed) && horizon === null) {
    throw new Error('规程包含时序状态，但没有任何 observe ... for step N 给出观测窗口');
  }
  if (horizon === null) horizon = 1;

  const exogenous = program.exogenous.map((stmt) => ({
    name: stmt.name,
    values: enumerateDomain(stmt.domain, constantScope),
  }));

  const actions = new Map();
  for (const stmt of program.actions) {
    if (!actions.has(stmt.name)) actions.set(stmt.name, { name: stmt.name, params: stmt.params, versions: new Map() });
    const entry = actions.get(stmt.name);
    if (entry.versions.has(stmt.version)) {
      throw new Error(`动作 ${stmt.name} 的版本 ${stmt.version} 重复定义`);
    }
    entry.versions.set(stmt.version, stmt.expr);
  }
  for (const [name, entry] of actions) {
    if (!entry.versions.has('default')) {
      throw new Error(`动作 ${name} 缺少默认版本（action ${name} = ...）`);
    }
  }

  const timedNames = new Set(mergedStates.filter((s) => s.timed).map((s) => s.name));

  for (const iv of program.interventions) {
    if (!actions.has(iv.action)) throw new Error(`干预点名的动作 ${iv.action} 未声明`);
    if (iv.version && !actions.get(iv.action).versions.has(iv.version)) {
      throw new Error(`干预要求的版本 ${iv.version} 在动作 ${iv.action} 上不存在`);
    }
  }

  return {
    scenario: program.scenario,
    horizon,
    exogenous,
    constants,
    actions,
    states: mergedStates,
    timedNames,
    observations: program.observations,
    interventions: program.interventions,
    queries: program.queries,
    raw: program,
  };
}

function enumerateDomain(domain, scope) {
  if (domain.kind === 'set') {
    return domain.values.map((expr) => evalNode(expr, scope));
  }
  const low = evalNode(domain.low, scope);
  const high = evalNode(domain.high, scope);
  const grid = domain.grid ? evalNode(domain.grid, scope) : 1;
  if (!Number.isInteger(grid) || grid < 1) throw new Error('区间 grid 必须是不小于 1 的整数');
  if (high < low) throw new Error('外因区间上界小于下界');
  const values = [];
  for (let i = 0; i <= grid; i += 1) {
    values.push(low + ((high - low) * i) / grid);
  }
  return values;
}

export function enumerateExogenous(model) {
  const assignments = [{}];
  for (const { name, values } of model.exogenous) {
    const next = [];
    for (const partial of assignments) {
      for (const value of values) next.push({ ...partial, [name]: value });
    }
    assignments.splice(0, assignments.length, ...next);
  }
  return assignments;
}

function buildActionClosure(model, entry, expr, baseScope, params) {
  if (params.length === 0) {
    // 零参动作挂成惰性 thunk：裸引用在当前作用域（含当步 prev/step）重新求值，
    // 保证动作方程对同次作用状态的依赖不被提前固化。
    const thunk = () => evalNode(expr, baseScope);
    thunk.__thunk__ = true;
    return thunk;
  }
  return (...args) => {
    if (args.length !== params.length) {
      throw new Error(`动作 ${entry.name} 需要 ${params.length} 个参数，实际收到 ${args.length}`);
    }
    const local = { ...baseScope };
    params.forEach((p, i) => { local[p] = args[i]; });
    return evalNode(expr, local);
  };
}

// overrides: Map<actionName, {kind:'version', version} | {kind:'inline', expr}>
export function run(model, { exogenous, overrides = new Map(), horizon = model.horizon } = {}) {
  for (const { name } of model.exogenous) {
    if (!(name in exogenous)) throw new Error(`运行缺少外因 ${name}`);
  }
  const actionVersion = {};
  const scope = { ...BUILTINS, ...Object.fromEntries(model.constants), ...exogenous, step: 0 };

  // 动作层：零参动作求值为数值，带参动作成为函数
  for (const [name, entry] of model.actions) {
    const override = overrides.get(name);
    let expr;
    if (override?.kind === 'inline') {
      expr = override.expr;
      actionVersion[name] = { kind: 'inline', source: exprText(override.expr) };
    } else if (override?.kind === 'version') {
      if (!entry.versions.has(override.version)) {
        throw new Error(`动作 ${name} 没有版本 ${override.version}`);
      }
      expr = entry.versions.get(override.version);
      actionVersion[name] = { kind: 'version', version: override.version };
    } else {
      expr = entry.versions.get('default');
      actionVersion[name] = { kind: 'version', version: 'default' };
    }
    scope[name] = buildActionClosure(model, entry, expr, scope, entry.params);
  }

  const states = {};
  const scalarStates = model.states.filter((s) => !s.timed);
  const timedStates = model.states.filter((s) => s.timed);
  // 先算完所有单轮状态再并入作用域，避免名称在自身方程里解析到空容器
  for (const state of scalarStates) states[state.name] = evalNode(state.expr, scope);
  Object.assign(scope, states);

  // 时序状态先建数组并入作用域，递推方程通过下标访问已写入的历史步
  for (const state of timedStates) states[state.name] = [];
  Object.assign(scope, states);

  for (let t = 0; t < horizon; t += 1) {
    scope.step = t;
    scope.prev = (arr) => (t === 0 ? undefined : arr[t - 1]);
    for (const state of timedStates) {
      const expr = t === 0 ? state.init : state.expr;
      states[state.name].push(evalNode(expr, scope));
    }
  }

  // 观测分两类：
  //   observe name = expr        命名测量，运行时求值，可被后续观测引用
  //   observe name ==|<=|... rhs 事实约束（谓词），溯因时直接参与筛选
  const observations = [];
  const observationScope = {};
  for (const obs of model.observations) {
    if (obs.constraint) {
      observations.push({
        name: obs.name,
        constraint: obs.constraint,
        predicate: obs.constraint.predicate,
        expected: evalNode(obs.constraint.value, scope),
      });
    } else {
      const value = evalNode(obs.expr, { ...scope, ...observationScope });
      observationScope[obs.name] = value;
      observations.push({ name: obs.name, value });
    }
  }
  const observationValues = Object.fromEntries(
    observations.filter((o) => !o.constraint).map((o) => [o.name, o.value]),
  );
  return {
    scenario: model.scenario,
    horizon,
    exogenous: { ...exogenous },
    states,
    observations: observationValues,
    constraints: observations.filter((o) => o.constraint),
    actionVersion,
  };
}

function exprText(node) {
  // 内联干预没有源码片段，用稳定的 AST 简写代替
  return JSON.stringify(node);
}

function lookupNamed(result, model, name) {
  // 观测与可读状态优先；最后才回退到外因名
  if (name in result.observations) return result.observations[name];
  if (name in result.states) {
    const value = result.states[name];
    return Array.isArray(value) ? value[value.length - 1] : value;
  }
  if (name in result.exogenous) return result.exogenous[name];
  throw new Error(`事实或查询中的名称 ${name} 未声明`);
}

export function checkFacts(result, model, facts) {
  // 规程内声明的观测约束（observe x == 2 等）始终参与筛选
  for (const constraint of result.constraints ?? []) {
    const actual = lookupNamed(result, model, constraint.name);
    if (!compare(actual, constraint.predicate, constraint.expected)) return false;
  }
  for (const [name, expected] of Object.entries(facts)) {
    const actual = lookupNamed(result, model, name);
    if (typeof actual === 'boolean' || typeof expected === 'boolean') {
      if (actual !== expected) return false;
    } else if (typeof expected === 'object' && expected !== null && 'predicate' in expected) {
      // 谓词事实：{predicate: '>=', value: 15}，用于阈值型观测
      if (!compare(actual, expected.predicate, expected.value)) return false;
    } else if (Math.abs(actual - expected) > EPS * Math.max(1, Math.abs(actual), Math.abs(expected))) {
      return false;
    }
  }
  return true;
}

function compare(actual, predicate, expected) {
  switch (predicate) {
    case '==': return actual === expected;
    case '!=': return actual !== expected;
    case '<': return actual < expected;
    case '<=': return actual <= expected;
    case '>': return actual > expected;
    case '>=': return actual >= expected;
    default:
      throw new Error(`未知谓词 ${predicate}`);
  }
}

// 溯因：用已见状态/观测限制外因，保留全部可行解释，不挑唯一答案。
export function abduce(model, { facts = {}, horizon = model.horizon } = {}) {
  const candidates = [];
  for (const exogenous of enumerateExogenous(model)) {
    const result = run(model, { exogenous, horizon });
    if (checkFacts(result, model, facts)) {
      candidates.push({
        id: `h${candidates.length + 1}`,
        exogenous,
        states: result.states,
        observations: result.observations,
        actionVersion: result.actionVersion,
      });
    }
  }
  return {
    scenario: model.scenario,
    horizon,
    facts: { ...facts },
    candidates,
  };
}

// 反事实：同一外因、同次作用依赖，仅替换被点名动作方程。
export function counterfactual(model, candidate, intervention, { horizon = model.horizon } = {}) {
  const overrides = new Map();
  if (intervention.expr) {
    overrides.set(intervention.action, { kind: 'inline', expr: intervention.expr });
  } else {
    overrides.set(intervention.action, { kind: 'version', version: intervention.version });
  }
  const result = run(model, { exogenous: candidate.exogenous, overrides, horizon });
  return {
    candidateId: candidate.id,
    exogenous: candidate.exogenous,
    intervention: {
      action: intervention.action,
      version: intervention.version ?? null,
      inline: intervention.expr ? exprText(intervention.expr) : null,
    },
    ...result,
  };
}

// 对每个旧解释执行同一干预，保留成对的可能结果。
export function pairedCounterfactuals(model, abductionResult, intervention, options) {
  return abductionResult.candidates.map((candidate) => ({
    explanation: candidate,
    counterfactual: counterfactual(model, candidate, intervention, options),
  }));
}

export function runQuery(model, result, query) {
  const scope = {};
  for (const name of Object.keys(result.observations)) scope[name] = result.observations[name];
  for (const [name, value] of Object.entries(result.states)) {
    scope[name] = Array.isArray(value) ? value[value.length - 1] : value;
  }
  Object.assign(scope, result.exogenous);
  const terms = query.terms.map((node) => evalNode(node, scope));
  const filters = query.filters.map((node) => evalPredicate(node, scope));
  return { terms, filters, holds: filters.every(Boolean) };
}

export function programHash(source) {
  return createHash('sha256').update(source).digest('hex');
}

export function basisHash(source, interventions) {
  const basis = {
    program: programHash(source),
    interventions: interventions.map((iv) => ({
      action: iv.action,
      version: iv.version ?? null,
      inline: iv.expr ? exprText(iv.expr) : null,
    })),
  };
  return createHash('sha256').update(canonicalJson(basis)).digest('hex');
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}
