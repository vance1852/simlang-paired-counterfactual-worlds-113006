// 表达式求值：在给定作用域内求值 parser 产出的 AST。
// 作用域是普通对象/Map 的多层合并视图，由 scm.mjs 组装。

export const EPS = 1e-9;

function assertNumber(value, where) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new Error(`${where} 需要数值，实际得到 ${JSON.stringify(value)}`);
  }
  return value;
}

function isClose(a, b) {
  return Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));
}

export const BUILTINS = {
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  abs: (x) => Math.abs(x),
  sqrt: (x) => Math.sqrt(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  exp: (x) => Math.exp(x),
  log: (x) => Math.log(x),
  pow: (x, y) => x ** y,
  // 三元条件函数：ifelse(条件, 真值, 假值)，两个分支都会传入但按需选择
  ifelse: (cond, whenTrue, whenFalse) => (cond ? whenTrue : whenFalse),
  sum: (arr) => arr.reduce((acc, x) => acc + x, 0),
  final: (arr) => arr[arr.length - 1],
  // 第一个为真（或非零）的步号，找不到返回 horizon 哨兵
  firstTrue: (arr, horizon) => {
    for (let t = 0; t < arr.length; t += 1) {
      if (arr[t] === true || arr[t] === 1) return t;
    }
    return horizon + 1;
  },
};

export function evalNode(node, scope) {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'bool':
      return node.value;
    case 'ref': {
      if (!(node.name in scope)) {
        throw new Error(`名称 ${node.name} 未声明或在此处不可见`);
      }
      const value = scope[node.name];
      if (typeof value === 'function') {
        // 零参动作的惰性取值器：裸引用即按当前步重新求值
        if (value.__thunk__) return value();
        throw new Error(`动作函数 ${node.name} 必须以调用形式 ${node.name}(...) 使用`);
      }
      return value;
    }
    case 'index': {
      const target = evalNode(node.target, scope);
      const index = evalNode(node.index, scope);
      if (!Array.isArray(target)) {
        throw new Error('下标访问的目标必须是时序状态');
      }
      if (!Number.isInteger(index) || index < 0 || index >= target.length) {
        throw new Error(`下标 ${index} 越界（长度 ${target.length}）`);
      }
      return target[index];
    }
    case 'call': {
      const fn = scope[node.name] ?? BUILTINS[node.name];
      if (typeof fn !== 'function') {
        throw new Error(`${node.name} 不是可调用的动作或内置函数`);
      }
      return fn(...node.args.map((arg) => evalNode(arg, scope)));
    }    case 'neg':
      return -assertNumber(evalNode(node.expr, scope), '一元负号');
    case 'not':
      return !evalNode(node.expr, scope);
    case 'binary':
      return evalBinary(node, scope);
    default:
      throw new Error('内部错误：未知表达式节点 ' + node.kind);
  }
}

function evalBinary(node, scope) {
  const op = node.op;
  if (op === 'and') return evalNode(node.left, scope) && evalNode(node.right, scope);
  if (op === 'or') return evalNode(node.left, scope) || evalNode(node.right, scope);

  const left = evalNode(node.left, scope);
  const right = evalNode(node.right, scope);
  switch (op) {
    case '+': return left + right;
    case '-': return left - right;
    case '*': return left * right;
    case '/': return left / right;
    case '^': return left ** right;
    case '==':
      return typeof left === 'boolean' || typeof right === 'boolean'
        ? left === right
        : isClose(left, right);
    case '!=':
      return typeof left === 'boolean' || typeof right === 'boolean'
        ? left !== right
        : !isClose(left, right);
    case '<': return left < right;
    case '<=': return left <= right;
    case '>': return left > right;
    case '>=': return left >= right;
    default:
      throw new Error('内部错误：未知运算符 ' + op);
  }
}

export function evalPredicate(node, scope) {
  return evalNode(node, scope) === true;
}
