import { parse, type SyntaxNode } from '@kiki/tree-sitter-bash';
import type { LocalHeavyTasksConfig } from './configSection';
import type { LocalHeavyTaskReason } from './localHeavyTasks';

const BUILD_SCRIPTS = /^(?:build|test|typecheck|lint)(?::|$)/;
const LONG_RUNNING = /^(?:dev|serve|start|watch)(?::|$)/;
const WATCH_FLAG = /^(?:--watch(?:All)?(?:=true)?|--watch-all|--ui)$/i;
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

function staticWord(node: SyntaxNode): string | undefined {
  if (node.type === 'command_name') {
    const child = node.namedChildren[0];
    return child === undefined ? undefined : staticWord(child);
  }
  if (node.type === 'raw_string') return node.text.slice(1, -1);
  if (node.type === 'string' && node.namedChildren.every((child) => child.type === 'string_content')) {
    return node.text.slice(1, -1).replaceAll(/\\(["\\$`\n])/g, (_, next: string) => next === '\n' ? '' : next);
  }
  if ((node.type === 'word' || node.type === 'number') && !/[$*?[\]{}~]/.test(node.text)) {
    return node.text.replaceAll(/\\(.)/g, '$1');
  }
  return undefined;
}

type StaticArgv = Array<string | undefined>;

function commandVectors(root: SyntaxNode): StaticArgv[] {
  const result: StaticArgv[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.type === 'function_definition') continue;
    pending.push(...node.namedChildren);
    if (node.type !== 'command') continue;
    const children = node.namedChildren;
    const start = children.findIndex((child) => child.type === 'command_name');
    if (start < 0) continue;
    const argv = children.slice(start).map(staticWord);
    if (argv[0] !== undefined) result.push(argv);
  }
  return result;
}

function executable(program: string | undefined): string {
  return (program?.split('/').at(-1) ?? '').replace(/\.(?:exe|cmd)$/i, '').toLowerCase();
}

function unwrapCommand(argv: StaticArgv): StaticArgv {
  for (let i = 0; i < argv.length; i++) {
    const program = executable(argv[i]);
    if (program === 'env') {
      while (argv[i + 1] === '--' || /^[\w]+=.*/.test(argv[i + 1] ?? '')) i++;
    } else if (program === 'npx' || program === 'bunx') {
      while (argv[i + 1] === '--' || argv[i + 1] === '-y' || argv[i + 1] === '--yes') i++;
    } else if (PACKAGE_MANAGERS.has(program) && argv[i + 1] === 'exec') {
      i += argv[i + 2] === '--' ? 2 : 1;
    } else {
      return argv.slice(i);
    }
  }
  return [];
}

function classifyVector(argv: StaticArgv): 'ignore' | 'service' | 'heavy' | undefined {
  const [program, subcommand, next] = argv;
  const name = executable(program);
  const args = argv.slice(1).filter((word): word is string => word !== undefined);
  const script = subcommand === 'run' ? next ?? '' : subcommand ?? '';
  if (args.some((arg) => arg === '--help' || arg === '--version' || arg === '-h' || arg === '--list' || arg === '--listTests' || arg === '--list-tests' || arg === '--dry-run')) return 'ignore';
  if (name === 'dotnet') {
    if (subcommand === 'watch') return 'service';
    if (subcommand === 'test' && args.includes('-t')) return 'ignore';
    if (subcommand === 'build' || subcommand === 'test' || subcommand === 'publish') return 'heavy';
  }
  if (PACKAGE_MANAGERS.has(name)) {
    if (LONG_RUNNING.test(script) || args.some((arg) => WATCH_FLAG.test(arg))) return 'service';
    if (BUILD_SCRIPTS.test(script)) return 'heavy';
  }
  if (['vite', 'vitest', 'jest', 'playwright', 'tsc', 'webpack', 'next'].includes(name)) {
    if ((name === 'vite' && (argv.length === 1 || subcommand === 'preview')) ||
      ((name === 'vite' || name === 'next') && LONG_RUNNING.test(subcommand ?? '')) ||
      (name === 'vitest' && (argv.length === 1 || subcommand === 'watch' || subcommand === 'dev') && !args.includes('--run')) ||
      (name === 'tsc' && args.includes('-w')) || args.some((arg) => WATCH_FLAG.test(arg))) return 'service';
    if (name === 'playwright') return subcommand === 'test' ? 'heavy' : undefined;
    if (name === 'vite' || name === 'next') return subcommand === 'build' ? 'heavy' : undefined;
    return 'heavy';
  }
  if (['pytest', 'make', 'cmake', 'ninja', 'cargo', 'go'].includes(name)) {
    if (name === 'cmake') return subcommand === '--build' ? 'heavy' : undefined;
    if (name === 'cargo' || name === 'go') return subcommand === 'build' || subcommand === 'test' ? 'heavy' : undefined;
    return 'heavy';
  }
  return undefined;
}

export function classifyLocalHeavyCommand(
  workspaceId: string,
  command: string,
  marked: boolean,
  rules: LocalHeavyTasksConfig['rules'],
): LocalHeavyTaskReason | undefined {
  const parsed = parse(command, { timeoutMs: 25, maxNodes: 10_000 });
  const vectors = parsed.ok && !parsed.hasError ? commandVectors(parsed.rootNode) : [];
  const classified = vectors.map((argv) => {
    const executableArgv = unwrapCommand(argv);
    return { argv, executableArgv, kind: classifyVector(executableArgv) };
  });
  if (classified.some(({ kind }) => kind === 'service')) return undefined;
  if (classified.some(({ kind }) => kind === 'heavy')) return 'builtin';
  const candidates = classified.filter(({ kind }) => kind !== 'ignore');
  if (candidates.some(({ argv, executableArgv }) => rules.some((rule) => rule.workspaceId === workspaceId &&
    (rule.argv.every((part, i) => argv[i] === part) || rule.argv.every((part, i) => executableArgv[i] === part))))) return 'rule';
  return marked && (candidates.length > 0 || vectors.length === 0) ? 'agent' : undefined;
}
