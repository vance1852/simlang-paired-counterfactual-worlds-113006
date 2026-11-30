# 因果场景语言的观测归因与反事实分支编译

用小型结构方程模型（SCM）描述一次试验：有界外因、可替换的动作方程、可读状态和
观测窗口都在一份本地规程里声明。工具链只用 Node.js 标准库，提供场景语言、反事实
执行和试验交付三件事。

- `src/dsl/`：词法与递归下降解析器。
- `src/engine/`：表达式求值、SCM 编译、有界外因枚举、溯因（abduction）、
  干预（intervention）与配对反事实。
- `src/evidence/`：只追加的证据登记册，记录观测修订、候选外因与每次试验回执。
- `src/delivery/`：NDJSON 线协议、lab/compact 两个端、共享/配对编译器与客户端。
- `bin/scm.mjs`：统一 CLI。
- `scenarios/ramp-car.program.txt`：模型车坡道规程。
- `fixtures/`：上一阶段的合成资料，新引擎保持兼容（见 `test/fixture-compat.test.mjs`）。

## 语义约定

1. **有界外因**：`cause u in {0,1}` 或 `cause u in 0..1 grid 4`，运行空间有限可枚举。
2. **可替换动作方程**：`action drive = ...` 给出默认版本，`action drive as brake = ...`
   声明命名版本；干预只替换被点名的动作，其余方程不动。
3. **同一外因、同次作用依赖**：反事实复用溯因得到的外因赋值；零参动作挂成惰性
   thunk，动作方程里的 `prev(v)` 在每个时间步按当前状态重新求值，不提前固化。
4. **观测窗口与两类观测**：`observe m = expr for step N` 定义命名测量并给出窗口；
   `observe m == rhs`（或 `<=`、`>=` 等）是事实约束，溯因时自动参与筛选。
5. **配对的可能结果**：两个符合旧观测的解释可能对同一干预给不同结果，工具保留
   「解释 → 反事实结果」的全部配对，不折叠成单一答案。

## 两个端

| 端 | 具名共享外因 | 执行内容 |
| --- | --- | --- |
| `lab`（`--target lab`） | 接受 `register-bundle` 分支包与 `bundleId` 引用 | 共享分支包一次请求返回全部配对 |
| `compact`（`--target compact`） | 拒绝任何具名引用（`SHARED_REFUSED`） | 只执行外因全部为显式数值的确定场景 |

请求必须带 `programHash` 与 `basisHash`；端上按规程重算 basisHash，不一致即拒绝。
回执带 `traceId/parentTraceId/counter/counterTotal`，可追回原观测轨迹，并显式返回
实际使用的外因与动作版本。

## 证据规则

- 观测修订是**累积**的：新事实叠加在旧事实上重新溯因，候选集只缩不扩。
- 旧试验若其外因仍在最新候选集中则**可复核**；证据版本或动作依据不同，就**不能
  当成新版干预的直接证据**（`verify` 同时给出 `replayable`、`sameBasis`、
  `directEvidence` 三个判定）。

## 快速演练

见 [docs/walkthrough.md](docs/walkthrough.md)。常用命令：

```bash
node --test                                   # 31 个测试
node bin/scm.mjs abduce scenarios/ramp-car.program.txt
node bin/scm.mjs counterfactual scenarios/ramp-car.program.txt
node bin/scm.mjs serve scenarios/ramp-car.program.txt --target lab --port 4101
node bin/scm.mjs serve scenarios/ramp-car.program.txt --target compact --port 4102
node bin/scm.mjs deliver scenarios/ramp-car.program.txt --mode shared  --endpoint 127.0.0.1:4101
node bin/scm.mjs deliver scenarios/ramp-car.program.txt --mode paired  --endpoint 127.0.0.1:4102 --budget 3
node bin/scm.mjs explain scenarios/ramp-car.program.txt '~stopStep=4' --action drive --version brake
```

事实参数写法：`name=value`、`name=true`、谓词 `name:>=:15`；`explain` 的结果事实
用 `~` 前缀与溯因事实区分。

## 既有资料

`fixtures/program.txt` 保存源声明，`fixtures/records.json` 保存合成记录，
`fixtures/wire.json` 保存两次 TCP 连接的十六进制分片。`input.mjs` 按
`manifest.json` 的 SHA-256 核对原始字节；`node input.mjs` 查看输入摘要。
分片边界没有消息含义，新协议的 NDJSON 重组测试覆盖任意切点。
