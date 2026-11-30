# 模型车坡道试验：端到端演练

场景：模型车从坡上滑下，离散时间步 `dt=1`，窗口 18 步。

- 外因 `mu`（地面阻力系数）取值 `{0.10, 0.21}`，外因 `v0`（初速度）取值 `{1.0, 2.0}`。
- 动作 `drive` 默认版本为 0；`brake` 版本在高速段随 `prev(v)` 加力、低速段保持
  恒定减速度，因此保留了对同次作用状态的依赖。
- 观测：`stopStep = firstTrue(stopped, horizon)`，约束 `lateStop == stopStep >= 15`。

四组外因在事实世界（`drive=0`）的停车步号：

| mu | v0 | stopStep | 停得晚？ |
| --- | --- | --- | --- |
| 0.10 | 1.0 | 19（窗口内未停） | 是 |
| 0.10 | 2.0 | 19 | 是 |
| 0.21 | 1.0 | 9 | 否 |
| 0.21 | 2.0 | 19 | 是 |

「停得晚」因此有两族解释：**地面阻力小**（mu=0.10 两行）和**起初速度高**
（mu=0.21、v0=2.0 一行）。

## 1. 溯因：用已见状态限制外因

```bash
node bin/scm.mjs abduce scenarios/ramp-car.program.txt
```

返回 3 个候选解释（h1/h2/h3），不会被压成一个答案。

## 2. 反事实：只换驱动方程，外因原样保留

```bash
node bin/scm.mjs counterfactual scenarios/ramp-car.program.txt
```

三个解释在 `brake` 干预下的配对结果：

| 候选 | 外因 | 刹车后 stopStep |
| --- | --- | --- |
| h1 | mu=0.10, v0=1.0 | 2 |
| h2 | mu=0.10, v0=2.0 | 4 |
| h3 | mu=0.21, v0=2.0 | 2 |

同一条观测、同一干预，h2 与另外两个解释给不同结果——配对的可能结果被完整保留。

## 3. 启动两个端

```bash
node bin/scm.mjs serve scenarios/ramp-car.program.txt --target lab --port 4101
node bin/scm.mjs serve scenarios/ramp-car.program.txt --target compact --port 4102
```

## 4. 登记观测并投递

```bash
# 第一次观测：停得晚（规程内约束自动参与，亦可追加事实）
node bin/scm.mjs observe scenarios/ramp-car.program.txt --registry /tmp/registry.json

# 共享模式：一个分支包 + 一次请求，只发 lab
node bin/scm.mjs deliver scenarios/ramp-car.program.txt \
  --mode shared --endpoint 127.0.0.1:4101 --registry /tmp/registry.json

# 配对模式：每候选一份显式输入，发 compact；预算 3 与候选数相等
node bin/scm.mjs deliver scenarios/ramp-car.program.txt \
  --mode paired --endpoint 127.0.0.1:4102 --registry /tmp/registry.json --budget 3
```

- 把共享请求发给 compact 会收到 `SHARED_REFUSED`。
- 预算小于候选数时编译直接报错，不会静默截断。
- 每条回执带 `exogenous` 与 `actionVersion`，可核验目标实际用了哪组外因和哪版方程。

## 5. 证据修订只影响部分候选

```bash
node bin/scm.mjs observe scenarios/ramp-car.program.txt mu=0.21 \
  --registry /tmp/registry.json
```

累积事实变成 `{lateStop==true, mu=0.21}`，只剩 h3（mu=0.21、v0=2.0）。

## 6. 复核旧试验，但不能拿它当新干预的证据

```bash
node bin/scm.mjs verify scenarios/ramp-car.program.txt \
  --registry /tmp/registry.json --action drive --version brake
```

- h3 的旧试验 `replayable=true`：外因仍可行，可按原轨迹复核；
- h1/h2 的旧试验 `replayable=false`：外因已被新事实排除，只能留档；
- 全部旧试验 `directEvidence=false`：证据版本已变，不能直接充当当前干预的证据。
- 换成 `--version softbrake` 时 `sameBasis=false`：动作依据不同，连同一依据都算不上。

## 7. 查某个反事实在哪组旧解释下发生

```bash
node bin/scm.mjs explain scenarios/ramp-car.program.txt '~stopStep=4' \
  --action drive --version brake
# 只匹配 h2（mu=0.10, v0=2.0）

node bin/scm.mjs explain scenarios/ramp-car.program.txt '~stopStep=2' \
  --action drive --version brake
# 匹配 h1 与 h3
```

`~` 前缀的事实作用于反事实结果，不带前缀的事实仍用于溯因。
