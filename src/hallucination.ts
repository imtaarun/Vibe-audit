/**
 * API Hallucination Detector
 *
 * Parses source files using the TypeScript Compiler API, extracts static method/function
 * calls from imported packages, then cross-references them against the actual type
 * definitions (.d.ts files) of those packages.
 *
 * LIMITATIONS:
 * - Only static call expressions are analysed. Dynamic calls like `obj[methodName]()`
 *   are intentionally skipped — the method name isn't statically knowable.
 * - Only named imports and namespace imports are tracked. Default-import member calls
 *   (e.g. `import foo from 'bar'; foo.method()`) require that the package exports a
 *   typed default — if the type is `any` or unknown the call is skipped.
 * - Re-exported symbols and barrel files are not followed transitively.
 * - When in doubt the detector skips the call rather than producing a false positive.
 */

import ts from "typescript";
import * as path from "path";
import * as fs from "fs";

export interface HallucinationIssue {
  file: string;
  line: number;
  column: number;
  packageName: string;
  calledMethod: string;
  message: string;
}

/** Maps a local binding name → the package it was imported from. */
type ImportMap = Map<string, { packageName: string; isNamespace: boolean }>;

export function detectHallucinations(
  projectRoot: string,
  sourceFiles: string[]
): HallucinationIssue[] {
  const issues: HallucinationIssue[] = [];

  // Build a TypeScript program over the target project so we get full type
  // information including node_modules type definitions.
  const configPath = ts.findConfigFile(projectRoot, ts.sys.fileExists, "tsconfig.json");
  let compilerOptions: ts.CompilerOptions = {
    allowJs: true,
    checkJs: false,
    noEmit: true,
    skipLibCheck: false,
    // NodeJs is the legacy name; fall back gracefully if the enum member
    // was renamed in the installed TypeScript version.
    moduleResolution:
      (ts.ModuleResolutionKind as unknown as Record<string, number>)["Node10"] ??
      (ts.ModuleResolutionKind as unknown as Record<string, number>)["NodeJs"] ??
      1,
  };

  if (configPath) {
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!configFile.error) {
      const parsed = ts.parseJsonConfigFileContent(
        configFile.config,
        ts.sys,
        path.dirname(configPath)
      );
      compilerOptions = { ...parsed.options, noEmit: true };
    }
  }

  const program = ts.createProgram(sourceFiles, compilerOptions);
  const checker = program.getTypeChecker();

  for (const filePath of sourceFiles) {
    const sourceFile = program.getSourceFile(filePath);
    if (!sourceFile) continue;

    const importMap = buildImportMap(sourceFile);
    if (importMap.size === 0) continue;

    visitNode(sourceFile, sourceFile, checker, importMap, filePath, issues);
  }

  return issues;
}

function buildImportMap(sourceFile: ts.SourceFile): ImportMap {
  const map: ImportMap = new Map();

  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;

    const packageName = stmt.moduleSpecifier.text;
    // Only analyse third-party packages (not relative imports or Node builtins).
    if (packageName.startsWith(".") || packageName.startsWith("/")) continue;
    if (isNodeBuiltin(packageName)) continue;

    const clause = stmt.importClause;
    if (!clause) continue;

    // `import * as ns from 'pkg'`
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
      map.set(clause.namedBindings.name.text, { packageName, isNamespace: true });
    }

    // `import { foo, bar as baz } from 'pkg'`
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) {
        const localName = el.name.text;
        map.set(localName, { packageName, isNamespace: false });
      }
    }

    // `import defaultExport from 'pkg'`
    if (clause.name) {
      map.set(clause.name.text, { packageName, isNamespace: false });
    }
  }

  return map;
}

function visitNode(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  importMap: ImportMap,
  filePath: string,
  issues: HallucinationIssue[]
): void {
  if (ts.isCallExpression(node)) {
    checkCallExpression(node, sourceFile, checker, importMap, filePath, issues);
  }
  ts.forEachChild(node, (child) =>
    visitNode(child, sourceFile, checker, importMap, filePath, issues)
  );
}

function checkCallExpression(
  node: ts.CallExpression,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  importMap: ImportMap,
  filePath: string,
  issues: HallucinationIssue[]
): void {
  const expr = node.expression;

  // We only handle static property access: `obj.method()` or `ns.obj.method()`
  // Dynamic element access like `obj[key]()` is intentionally skipped.
  if (!ts.isPropertyAccessExpression(expr)) return;

  const methodName = expr.name.text;
  const receiver = expr.expression;

  // Resolve the root identifier of the call chain.
  const rootIdent = getRootIdentifier(receiver);
  if (!rootIdent) return;

  const importInfo = importMap.get(rootIdent.text);
  if (!importInfo) return;

  // Get the type of the receiver (the object the method is called on).
  let receiverType: ts.Type;
  try {
    receiverType = checker.getTypeAtLocation(receiver);
  } catch {
    return; // Skip if type resolution fails.
  }

  // Bail out for `any` or `unknown` — we can't be confident.
  const flags = receiverType.getFlags();
  if (
    flags & ts.TypeFlags.Any ||
    flags & ts.TypeFlags.Unknown ||
    flags & ts.TypeFlags.Never
  ) {
    return;
  }

  // Check whether the type actually exposes this method/property.
  const symbol = checker.getPropertyOfType(receiverType, methodName);
  if (symbol) return; // Method exists — no issue.

  // One more escape hatch: if the type has an index signature, dynamic access
  // is valid so we can't be sure this is a hallucination.
  if (typeHasIndexSignature(receiverType, checker)) return;

  const { line, character } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile)
  );

  issues.push({
    file: filePath,
    line: line + 1,
    column: character + 1,
    packageName: importInfo.packageName,
    calledMethod: methodName,
    message: `Call to '${methodName}' which does not exist in the type definitions of '${importInfo.packageName}'`,
  });
}

/** Walk a property-access chain to its leftmost identifier. */
function getRootIdentifier(node: ts.Expression): ts.Identifier | null {
  if (ts.isIdentifier(node)) return node;
  if (ts.isPropertyAccessExpression(node)) return getRootIdentifier(node.expression);
  return null;
}

function typeHasIndexSignature(type: ts.Type, checker: ts.TypeChecker): boolean {
  const indexType = checker.getIndexTypeOfType(type, ts.IndexKind.String);
  if (indexType) return true;
  const numIndexType = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  return !!numIndexType;
}

/** Minimal set of Node.js built-in module names to exclude from analysis. */
function isNodeBuiltin(name: string): boolean {
  const builtins = new Set([
    "assert", "buffer", "child_process", "cluster", "console", "constants",
    "crypto", "dgram", "dns", "domain", "events", "fs", "http", "http2",
    "https", "inspector", "module", "net", "os", "path", "perf_hooks",
    "process", "punycode", "querystring", "readline", "repl", "stream",
    "string_decoder", "timers", "tls", "trace_events", "tty", "url", "util",
    "v8", "vm", "worker_threads", "zlib",
    // node: protocol versions
    ...Array.from({ length: 0 }).map((_, i) => `node:${i}`),
  ]);
  const bare = name.startsWith("node:") ? name.slice(5) : name;
  return builtins.has(bare);
}

/** Collect TypeScript/JavaScript source files under a directory. */
export function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  const ignored = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".nuxt"]);

  function walk(current: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (ignored.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/.test(entry.name)) {
        // Skip declaration files — we read those as type references, not source.
        if (entry.name.endsWith(".d.ts")) continue;
        results.push(full);
      }
    }
  }

  walk(dir);
  return results;
}
