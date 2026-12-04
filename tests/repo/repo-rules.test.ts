// Rules about how this repository's code fits together that the compiler can't see. Each one used
// to be a sentence in AGENTS.md; a failure here says what to do instead.
import { execFileSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { builtinModules } from 'module';
import { join } from 'path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');

/** Tracked and untracked-but-not-ignored files, relative to the root with `/` separators. */
const FILES = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\n')
  .filter((file) => file && existsSync(join(ROOT, file)));

const sourcesUnder = (prefix: string): string[] =>
  FILES.filter(
    (file) => file.startsWith(prefix) && /\.tsx?$/.test(file) && !file.endsWith('.d.ts')
  );

const parse = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, readFileSync(join(ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true);

/** The module specifiers a file imports, re-exports or requires for their runtime values. */
function valueImports(file: string): string[] {
  const source = parse(file);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause?.isTypeOnly ||
        (!clause?.name &&
          bindings &&
          ts.isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((element) => element.isTypeOnly));
      if (!onlyTypes) found.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      found.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

const packageName = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

describe('the preload', () => {
  // It's sandboxed and zod isn't bundled into it, so a runtime import of a schema would stop it
  // loading at all.
  it('imports the IPC contract and schemas for their types only', () => {
    const offenders = sourcesUnder('src/preload/').flatMap((file) =>
      valueImports(file)
        .filter((specifier) => /shared\/ipc\/(contract|schemas)|^zod$/.test(specifier))
        .map((specifier) => `${file}: ${specifier} (use \`import type\`)`)
    );
    expect(offenders).toEqual([]);
  });
});

describe('IPC handlers', () => {
  it('are each registered in src/main/ipc/handlers/index.ts', () => {
    const index = readFileSync(join(ROOT, 'src/main/ipc/handlers/index.ts'), 'utf8');
    const unregistered = FILES.filter((file) =>
      /^src\/main\/ipc\/handlers\/[^/]+\.handlers\.ts$/.test(file)
    ).filter((file) => {
      const name = file.split('/').pop()!.replace(/\.ts$/, '');
      const exported = readFileSync(join(ROOT, file), 'utf8').match(
        /export function (register\w+Handlers)\b/
      )?.[1];
      return !index.includes(`'./${name}'`) || !exported || !index.includes(`${exported}()`);
    });
    expect(unregistered).toEqual([]);
  });
});

describe('packages the main process and preload import', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  // Bundled into out/ on purpose, as electron.vite.config.ts says, or supplied by Electron itself.
  // @sentry/electron is pure JS loaded only once error reporting starts; as a dependency it would
  // add some 88 MB of node_modules to the installer (see error-reporting.service.ts).
  const BUNDLED = new Set([
    'electron',
    '@electron-toolkit/utils',
    '@komla/remote-protocol',
    '@sentry/electron',
  ]);
  const builtins = new Set(builtinModules);
  const imported = new Map<string, string>();
  for (const file of [
    ...sourcesUnder('src/main/'),
    ...sourcesUnder('src/preload/'),
    ...sourcesUnder('src/shared/'),
  ]) {
    for (const specifier of valueImports(file)) {
      if (specifier.startsWith('.') || specifier.startsWith('node:')) continue;
      const name = packageName(specifier);
      if (!builtins.has(name) && !imported.has(name)) imported.set(name, file);
    }
  }

  // electron-vite bundles devDependencies into out/, which breaks native addons and packages that
  // read their own files at runtime; only `dependencies` ship in the installer's node_modules.
  it('are in dependencies, so they ship rather than being bundled', () => {
    const misplaced = [...imported]
      .filter(([name]) => !BUNDLED.has(name) && !pkg.dependencies[name])
      .map(([name, file]) => `${name}, imported by ${file}: move it to dependencies`);
    expect(misplaced).toEqual([]);
  });

  // Everything in dependencies ships again in the installer, so a renderer-only package there is
  // dead weight: Vite bundles it.
  it('are the only dependencies', () => {
    // Native modules load through require() with the name in a string, not an import.
    const mainText = [...sourcesUnder('src/main/'), ...sourcesUnder('src/preload/')]
      .map((file) => readFileSync(join(ROOT, file), 'utf8'))
      .join('\n');
    const unshipped = Object.keys(pkg.dependencies)
      .filter((name) => !imported.has(name) && !mainText.includes(`'${name}'`))
      .map((name) => `${name}: nothing in src/main or src/preload imports it; use npm install -D`);
    expect(unshipped).toEqual([]);
  });
});

describe('tests', () => {
  // A raw redefinition skips the bookkeeping that keeps a late restore from undoing a newer pin.
  // These files predate tests/helpers/platform.ts; don't add to the list.
  const RAW_PLATFORM_PINS = new Set([
    'tests/main/ipc/handlers/agent-settings.handlers.behavior.test.ts',
    'tests/main/lib/atomic-write.test.ts',
    'tests/main/lib/host-tool-env.test.ts',
    'tests/main/lib/shell.test.ts',
    'tests/main/lib/ssh-askpass-prompt.test.ts',
    'tests/main/services/agent-detection.service.test.ts',
    'tests/main/services/agent-preset.service.test.ts',
    'tests/main/services/claude-settings.service.test.ts',
    'tests/main/services/execution-location.test.ts',
    'tests/main/services/git/git-exec.test.ts',
    'tests/main/services/git/git-worktree.test.ts',
    'tests/main/services/metrics-collector.service.test.ts',
    'tests/main/services/project.service.test.ts',
    'tests/main/services/pty.service.test.ts',
    'tests/main/services/recent-folders.service.test.ts',
    'tests/main/services/ssh-connection-policy.test.ts',
    'tests/main/services/ssh-connection.service.test.ts',
    'tests/main/services/ssh-port-forward.service.test.ts',
    'tests/main/services/ssh-workspace.service.test.ts',
    'tests/main/services/update.service.test.ts',
    'tests/main/services/workspace-setup.service.test.ts',
    'tests/main/services/worktree-watcher.service.test.ts',
  ]);

  it('pin process.platform with tests/helpers/platform.ts', () => {
    const raw = sourcesUnder('tests/')
      .filter((file) => file !== 'tests/helpers/platform.ts' && !RAW_PLATFORM_PINS.has(file))
      .filter((file) =>
        /defineProperty\(\s*process\s*,\s*['"]platform['"]/.test(
          readFileSync(join(ROOT, file), 'utf8')
        )
      )
      .map((file) => `${file}: use pinPlatform() or onPlatform() from tests/helpers/platform.ts`);
    expect(raw).toEqual([]);
  });
});

describe('end-to-end tests', () => {
  // launchElectronApp() keeps native menus from opening: one holds macOS in its own event loop, so
  // the app can't close and teardown hangs.
  it('launch the app through e2e/electron-app.ts', () => {
    const direct = FILES.filter((file) => /^e2e\/.*\.test\.ts$/.test(file))
      .filter((file) => /\b_electron\b/.test(readFileSync(join(ROOT, file), 'utf8')))
      .map((file) => `${file}: use the electron-app fixture or launchElectronApp()`);
    expect(direct).toEqual([]);
  });
});

describe('REVIEW.md', () => {
  // /ready reads it to pick a review level, so a path that no longer exists silently drops a
  // trust boundary to `medium`.
  it('names only paths that exist', () => {
    const review = readFileSync(join(ROOT, 'REVIEW.md'), 'utf8');
    const paths = [...review.matchAll(/`([^`\s]+)`/g)]
      .map(([, token]) => token)
      .filter((token) => !token.startsWith('/') && (token.includes('/') || /\.\w+$/.test(token)));
    const toRegExp = (pattern: string): RegExp =>
      new RegExp(
        `^${pattern
          .split('*')
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('[^/]*')}`
      );
    const missing = [...new Set(paths)].filter((path) => {
      const pattern = toRegExp(path);
      return !FILES.some((file) => pattern.test(file));
    });
    expect(paths.length).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });
});
