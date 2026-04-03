/**
 * Security Anti-Pattern Scanner
 *
 * Wraps Semgrep as a subprocess. Custom rules live in the `rules/` directory
 * so they can be extended independently of the tool code.
 *
 * Semgrep is an OPTIONAL dependency. If the `semgrep` binary is not found on
 * PATH the scanner skips gracefully and returns an empty result with a warning.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

// ESM equivalent of __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const execFileAsync = promisify(execFile);

export interface SecurityIssue {
  file: string;
  line: number;
  column: number;
  ruleId: string;
  severity: "ERROR" | "WARNING" | "INFO";
  message: string;
}

export interface SecurityScanResult {
  issues: SecurityIssue[];
  skipped: boolean;
  skipReason?: string;
}

/** Absolute path to the bundled rules directory.
 *
 * When packaged as a standalone binary via pkg, __dirname points inside the
 * virtual snapshot filesystem. Semgrep needs a real on-disk path, so we
 * extract the rules to a temp directory in that case.
 */
function getRulesDir(): string {
  const candidate = path.resolve(__dirname, "..", "rules");

  // pkg sets process.pkg when running inside a packaged binary.
  // In that case __dirname resolves into the virtual snapshot (/snapshot/...),
  // which Semgrep (an external process) cannot read. Extract to a temp dir.
  if ((process as NodeJS.Process & { pkg?: unknown }).pkg) {
    return extractRulesToTemp(candidate);
  }

  return candidate;
}

/** Extract embedded rules to a real temp directory for Semgrep to read. */
function extractRulesToTemp(snapshotRulesDir: string): string {
  const tmpDir = path.join(os.tmpdir(), `vibe-audit-rules-${process.pid}`);

  if (!fs.existsSync(tmpDir)) {
    fs.mkdirSync(tmpDir, { recursive: true });
    for (const file of fs.readdirSync(snapshotRulesDir)) {
      fs.copyFileSync(
        path.join(snapshotRulesDir, file),
        path.join(tmpDir, file)
      );
    }
  }

  return tmpDir;
}

/** Check whether `semgrep` is available on PATH. */
async function isSemgrepAvailable(): Promise<boolean> {
  try {
    await execFileAsync("semgrep", ["--version"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** Parse the JSON output produced by `semgrep --json`. */
function parseSemgrepOutput(raw: string): SecurityIssue[] {
  let parsed: SemgrepJsonOutput;
  try {
    parsed = JSON.parse(raw) as SemgrepJsonOutput;
  } catch {
    return [];
  }

  const issues: SecurityIssue[] = [];
  for (const result of parsed.results ?? []) {
    issues.push({
      file: result.path,
      line: result.start.line,
      column: result.start.col,
      ruleId: result.check_id,
      severity: normaliseSeverity(result.extra?.severity ?? "WARNING"),
      message: result.extra?.message ?? result.check_id,
    });
  }
  return issues;
}

function normaliseSeverity(raw: string): SecurityIssue["severity"] {
  const upper = raw.toUpperCase();
  if (upper === "ERROR" || upper === "CRITICAL" || upper === "HIGH") return "ERROR";
  if (upper === "INFO" || upper === "LOW") return "INFO";
  return "WARNING";
}

export async function runSecurityScan(
  targetDir: string
): Promise<SecurityScanResult> {
  const available = await isSemgrepAvailable();
  if (!available) {
    return {
      issues: [],
      skipped: true,
      skipReason:
        "semgrep not found on PATH — install it with `pip install semgrep` or `brew install semgrep` to enable the security scanner.",
    };
  }

  const rulesDir = getRulesDir();
  if (!fs.existsSync(rulesDir)) {
    return {
      issues: [],
      skipped: true,
      skipReason: `Rules directory not found at ${rulesDir}`,
    };
  }

  const args = [
    "--json",
    "--config",
    rulesDir,
    "--no-git-ignore", // Respect the user's explicit target dir.
    "--quiet",
    targetDir,
  ];

  let stdout = "";
  let stderr = "";

  try {
    const result = await execFileAsync("semgrep", args, {
      timeout: 120_000,
      maxBuffer: 50 * 1024 * 1024, // 50 MB
    });
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (err: unknown) {
    // Semgrep exits with code 1 when it finds issues — that's not an error for us.
    const execError = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number;
    };
    if (execError.stdout) {
      stdout = execError.stdout;
      stderr = execError.stderr ?? "";
    } else {
      return {
        issues: [],
        skipped: true,
        skipReason: `semgrep execution failed: ${execError.message}`,
      };
    }
  }

  void stderr; // stderr may contain informational messages we don't need.

  const issues = parseSemgrepOutput(stdout);
  return { issues, skipped: false };
}

interface SemgrepJsonOutput {
  results?: SemgrepResult[];
  errors?: unknown[];
}

interface SemgrepResult {
  check_id: string;
  path: string;
  start: { line: number; col: number };
  end: { line: number; col: number };
  extra?: {
    message?: string;
    severity?: string;
    lines?: string;
  };
}
