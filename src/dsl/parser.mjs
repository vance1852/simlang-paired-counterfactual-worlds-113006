// 场景语言语法分析：基于 lexer 记号流的递归下降解析器。
// 语句：scenario / cause / const / action / state / observe / intervene / query
import { lex } from './lexer.mjs';

class Parser {
  constructor(source) {
    this.source = source;
    this.tokens = lex(source);
    this.pos = 0;
  }

  peek(offset = 0) {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  next() {
    const token = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return token;
  }

  expect(value) {
    const token = this.peek();
    if (token.type !== 'punct' || token.value !== value) {
      throw new Error(`第 ${token.line} 行第 ${token.col} 列期望 ${value}，实际为 ${token.type}:${token.value}`);
    }
    return this.next();
  }

  expectKeyword(word) {
    const token = this.peek();
    if (token.type !== 'ident' || !token.keyword || token.value !== word) {
      throw new Error(`第 ${token.line} 行第 ${token.col} 列期望关键字 ${word}`);
    }
    return this.next();
  }

  consumeIf(value) {
    const token = this.peek();
    if (token.type === 'punct' && token.value === value) {
      this.next();
      return true;
    }
    return false;
  }

  consumeIdent() {
    const token = this.peek();
    if (token.type !== 'ident') {
      throw new Error(`第 ${token.line} 行第 ${token.col} 列期望名称，实际为 ${token.value}`);
    }
    return this.next().value;
  }

  isKeyword(word) {
    const token = this.peek();
    return token.type === 'ident' && token.keyword && token.value === word;
  }

  // ---------- 表达式（Pratt 优先级爬升） ----------
  parseExpression() {
    return this.parseBinary(0);
  }

  parseBinary(minPrec) {
    let left = this.parseUnary();
    for (;;) {
      const token = this.peek();
      const op = token.type === 'punct'
        ? token.value
        : token.type === 'ident' && token.keyword && (token.value === 'and' || token.value === 'or')
          ? token.value
          : null;
      const prec = BINARY_PRECEDENCE[op];
      if (prec === undefined || prec < minPrec) break;
      this.next();
      const right = this.parseBinary(prec + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  parseUnary() {
    const token = this.peek();
    if (token.type === 'punct' && token.value === '-') {
      this.next();
      return { kind: 'neg', expr: this.parseUnary() };
    }
    if (token.type === 'ident' && token.keyword && token.value === 'not') {
      this.next();
      return { kind: 'not', expr: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let node = this.parsePrimary();
    for (;;) {
      const token = this.peek();
      if (token.type === 'punct' && token.value === '[') {
        this.next();
        const index = this.parseExpression();
        this.expect(']');
        node = { kind: 'index', target: node, index };
      } else if (token.type === 'punct' && token.value === '(') {
        if (node.kind !== 'ref') {
          throw new Error(`第 ${token.line} 行第 ${token.col} 列函数调用的左侧必须是名称`);
        }
        this.next();
        const args = [];
        if (!(this.peek().type === 'punct' && this.peek().value === ')')) {
          args.push(this.parseExpression());
          while (this.consumeIf(',')) args.push(this.parseExpression());
        }
        this.expect(')');
        node = { kind: 'call', name: node.name, args };
      } else {
        break;
      }
    }
    return node;
  }

  parsePrimary() {
    const token = this.peek();
    if (token.type === 'num') {
      this.next();
      return { kind: 'num', value: token.value };
    }
    if (token.type === 'punct' && token.value === '(') {
      this.next();
      const expr = this.parseExpression();
      this.expect(')');
      return expr;
    }
    if (token.type === 'ident') {
      this.next();
      if (token.keyword && (token.value === 'true' || token.value === 'false')) {
        return { kind: 'bool', value: token.value === 'true' };
      }
      return { kind: 'ref', name: token.value };
    }
    throw new Error(`第 ${token.line} 行第 ${token.col} 列无法解析的表达式记号 ${token.value}`);
  }

  // ---------- 语句 ----------
  parseProgram() {
    const program = {
      scenario: null,
      exogenous: [],
      constants: [],
      actions: [],
      states: [],
      observations: [],
      interventions: [],
      queries: [],
    };
    while (this.peek().type !== 'eof') {
      const stmt = this.parseStatement();
      if (stmt) this.dispatch(program, stmt);
      if (!this.consumeIf(';')) {
        if (this.peek().type !== 'eof') this.expect(';');
      }
    }
    return program;
  }

  dispatch(program, stmt) {
    switch (stmt.kind) {
      case 'scenario':
        program.scenario = stmt.name;
        break;
      case 'cause':
        program.exogenous.push(stmt);
        break;
      case 'const':
        program.constants.push(stmt);
        break;
      case 'action':
        program.actions.push(stmt);
        break;
      case 'state':
        program.states.push(stmt);
        break;
      case 'observe':
        program.observations.push(stmt);
        break;
      case 'intervene':
        program.interventions.push(stmt);
        break;
      case 'query':
        program.queries.push(stmt);
        break;
      default:
        throw new Error('内部错误：未知语句 ' + stmt.kind);
    }
  }

  parseStatement() {
    const token = this.peek();
    if (token.type !== 'ident' || !token.keyword) {
      throw new Error(`第 ${token.line} 行第 ${token.col} 列语句必须以关键字开头`);
    }
    switch (token.value) {
      case 'scenario':
        return this.parseScenario();
      case 'cause':
        return this.parseCause();
      case 'const':
        return this.parseConst();
      case 'action':
        return this.parseAction();
      case 'state':
        return this.parseState();
      case 'observe':
        return this.parseObserve();
      case 'intervene':
        return this.parseIntervene();
      case 'query':
        return this.parseQuery();
      default:
        throw new Error(`第 ${token.line} 行第 ${token.col} 列未预期的关键字 ${token.value}`);
    }
  }

  parseScenario() {
    this.expectKeyword('scenario');
    const name = this.consumeIdent();
    return { kind: 'scenario', name };
  }

  parseDomain() {
    this.expect('{');
    const values = [];
    values.push(this.parseExpression());
    while (this.consumeIf(',')) values.push(this.parseExpression());
    this.expect('}');
    return { kind: 'set', values };
  }

  parseRange() {
    const low = this.parseExpression();
    this.expect('..');
    const high = this.parseExpression();
    const domain = { kind: 'range', low, high };
    if (this.isKeyword('grid')) {
      this.next();
      domain.grid = this.parseExpression();
    }
    return domain;
  }
  parseCause() {
    this.expectKeyword('cause');
    const name = this.consumeIdent();
    this.expectKeyword('in');
    let domain;
    if (this.peek().type === 'punct' && this.peek().value === '{') {
      domain = this.parseDomain();
    } else {
      domain = this.parseRange();
    }
    return { kind: 'cause', name, domain };
  }

  parseConst() {
    this.expectKeyword('const');
    const name = this.consumeIdent();
    this.expect('=');
    const expr = this.parseExpression();
    return { kind: 'const', name, expr };
  }

  parseActionParams() {
    const params = [];
    if (this.consumeIf('(')) {
      params.push(this.consumeIdent());
      while (this.consumeIf(',')) params.push(this.consumeIdent());
      this.expect(')');
    }
    return params;
  }

  parseAction() {
    this.expectKeyword('action');
    const name = this.consumeIdent();
    const params = this.parseActionParams();
    let version = 'default';
    if (this.isKeyword('as')) {
      this.next();
      version = this.consumeIdent();
    }
    this.expect('=');
    const expr = this.parseExpression();
    return { kind: 'action', name, params, version, expr };
  }
  parseState() {
    this.expectKeyword('state');
    const name = this.consumeIdent();
    // 三种形态：
    //   state x init = expr;   时序状态初值
    //   state x[step] = expr;  时序状态递推
    //   state x = expr;        单轮状态
    if (this.consumeIf('[')) {
      this.expectKeyword('step');
      this.expect(']');
      this.expect('=');
      const expr = this.parseExpression();
      return { kind: 'state', name, timed: true, expr };
    }
    if (this.isKeyword('init')) {
      this.next();
      this.expect('=');
      const init = this.parseExpression();
      return { kind: 'state', name, timed: true, init };
    }    this.expect('=');
    const expr = this.parseExpression();
    return { kind: 'state', name, timed: false, expr };
  }

  parseObserve() {
    this.expectKeyword('observe');
    const name = this.consumeIdent();
    const token = this.peek();
    // 事实约束：observe travel == 2; / observe lateStop == true;
    if (token.type === 'punct' && ['==', '!=', '<', '<=', '>', '>='].includes(token.value)) {
      this.next();
      const value = this.parseExpression();
      const stmt = { kind: 'observe', name, constraint: { predicate: token.value, value }, window: null };
      if (this.isKeyword('for')) {
        this.next();
        this.expectKeyword('step');
        stmt.window = this.parseExpression();
      }
      return stmt;
    }
    // 命名测量：observe stopStep = firstTrue(...) for step horizon;
    this.expect('=');
    const expr = this.parseExpression();
    const stmt = { kind: 'observe', name, expr, window: null };
    if (this.isKeyword('for')) {
      this.next();
      this.expectKeyword('step');
      stmt.window = this.parseExpression();
    }
    return stmt;
  }

  parseIntervene() {
    this.expectKeyword('intervene');
    if (this.isKeyword('use')) {
      this.next();
      const action = this.consumeIdent();
      const version = this.consumeIdent();
      return { kind: 'intervene', action, version };
    }
    const action = this.consumeIdent();
    this.expect(':=');
    const expr = this.parseExpression();
    return { kind: 'intervene', action, expr };
  }

  parseQuery() {
    this.expectKeyword('query');
    const terms = [];
    if (this.isKeyword('pair')) {
      this.next();
      this.expect('(');
      terms.push(this.parseExpression());
      while (this.consumeIf(',')) terms.push(this.parseExpression());
      this.expect(')');
    } else {
      terms.push(this.parseExpression());
    }
    this.consumeIf(',');
    const filters = [];
    while (this.isKeyword('and')) {
      this.next();
      filters.push(this.parseExpression());
      this.consumeIf(',');
    }
    return { kind: 'query', terms, filters };
  }
}

const BINARY_PRECEDENCE = {
  or: 1,
  and: 2,
  '==': 3, '!=': 3,
  '<': 4, '<=': 4, '>': 4, '>=': 4,
  '+': 5, '-': 5,
  '*': 6, '/': 6,
  '^': 7,
};

export function parse(source) {
  return new Parser(source).parseProgram();
}
