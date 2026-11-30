// CLI 公共工具：加载规程、解析事实、准备登记册。
import { readFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { parse } from '../dsl/parser.mjs';
import { compile } from '../engine/scm.mjs';
import { Registry } from '../evidence/registry.mjs';

export async function loadProgram(programPath) {
  const source = await readFile(resolve(programPath), 'utf8');
  const program = parse(source);
  const model = compile(program);
  return { source, program, model };
}

export function defaultRegistryPath(programPath) {
  return join(dirname(resolve(programPath)), '.scm-registry.json');
}

export async function openRegistry(programPath, source, model, registryPath) {
  const file = registryPath ? resolve(registryPath) : defaultRegistryPath(programPath);
  return Registry.open(file, source, model);
}

// --fact name=value | --fact name:predicate:value，布尔用 true/false。
export function parseFactArgs(args) {
  const facts = {};
  for (const raw of args) {
    const colon = raw.split(':');
    if (colon.length === 3) {
      const [name, predicate, rawValue] = colon;
      facts[name] = { predicate, value: coerce(rawValue) };
      continue;
    }
    const eq = raw.indexOf('=');
    if (eq < 0) throw new Error(`事实参数应为 name=value 或 name:谓词:value，实际为 ${raw}`);
    facts[raw.slice(0, eq)] = coerce(raw.slice(eq + 1));
  }
  return facts;
}

function coerce(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const num = Number(raw);
  if (raw !== '' && !Number.isNaN(num)) return num;
  return raw;
}

export function print(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

export function selectIntervention(program, flags) {
  const action = flags.action ?? program.interventions[0]?.action;
  if (!action) throw new Error('规程没有可干预动作，且未用 --action 指定');
  if (flags.version) return { action, version: flags.version };
  if (flags.inline) return { action, inlineSource: flags.inline };
  const declared = program.interventions.find((iv) => iv.action === action);
  if (declared?.version) return { action, version: declared.version };
  if (declared?.expr) return { action, expr: declared.expr };
  throw new Error(`动作 ${action} 没有默认可用干预，请用 --version 或 --inline 指定`);
}