/**
 * Terminal output formatting
 *
 * Colour scheme:
 *   Red    → security issues (high confidence, exploitable)
 *   Yellow → hallucination issues (API calls that don't exist)
 *   Cyan   → file paths / structural info
 *   Bold   → headings and counts
 */

import chalk, { type ChalkInstance } from "chalk";
import type { HallucinationIssue } from "./hallucination.js";
import type { SecurityIssue } from "./security.js";

export interface ReportOptions {
  /** Quiet mode: only print the summary, not individual findings. */
  quiet?: boolean;
}

function formatLocation(file: string, line: number, col: number): string {
  return chalk.cyan(`${file}:${line}:${col}`);
}

function printHallucinationIssue(issue: HallucinationIssue): void {
  console.log(
    `  ${chalk.yellow("●")} ${formatLocation(issue.file, issue.line, issue.column)}`
  );
  console.log(`    ${chalk.yellow("HALLUCINATION")} [${chalk.bold(issue.packageName)}]`);
  console.log(`    ${issue.message}`);
  console.log();
}

function printSecurityIssue(issue: SecurityIssue): void {
  const label =
    issue.severity === "ERROR"
      ? chalk.red.bold("SECURITY")
      : issue.severity === "WARNING"
      ? chalk.red("SECURITY")
      : chalk.red.dim("SECURITY");

  const ruleShort = issue.ruleId.split(".").pop() ?? issue.ruleId;

  console.log(
    `  ${chalk.red("●")} ${formatLocation(issue.file, issue.line, issue.column)}`
  );
  console.log(`    ${label} [${chalk.bold(ruleShort)}]`);
  console.log(`    ${issue.message}`);
  console.log();
}

function printSectionHeader(title: string, count: number, colour: ChalkInstance): void {
  console.log(colour.bold(`\n── ${title} (${count}) ` + "─".repeat(Math.max(0, 50 - title.length))));
  console.log();
}

export interface ReportInput {
  hallucinationIssues: HallucinationIssue[];
  securityIssues: SecurityIssue[];
  semgrepSkipped: boolean;
  semgrepSkipReason?: string;
  targetDir: string;
  durationMs: number;
}

export function printReport(input: ReportInput, opts: ReportOptions = {}): void {
  const {
    hallucinationIssues,
    securityIssues,
    semgrepSkipped,
    semgrepSkipReason,
    targetDir,
    durationMs,
  } = input;

  const totalIssues = hallucinationIssues.length + securityIssues.length;

  console.log();
  console.log(chalk.bold("vibe-audit") + chalk.dim(" — AI/LLM code quality scanner"));
  console.log(chalk.dim(`Scanned: ${targetDir}`));
  console.log(chalk.dim(`Duration: ${(durationMs / 1000).toFixed(2)}s`));

  if (semgrepSkipped) {
    console.log();
    console.log(
      chalk.dim("⚠  Security scanner skipped: ") + chalk.dim(semgrepSkipReason ?? "")
    );
  }

  if (!opts.quiet) {
    if (hallucinationIssues.length > 0) {
      printSectionHeader("API Hallucinations", hallucinationIssues.length, chalk.yellow);
      for (const issue of hallucinationIssues) {
        printHallucinationIssue(issue);
      }
    }

    if (securityIssues.length > 0) {
      printSectionHeader("Security Anti-Patterns", securityIssues.length, chalk.red);
      for (const issue of securityIssues) {
        printSecurityIssue(issue);
      }
    }
  }

  console.log(chalk.bold("\n── Summary " + "─".repeat(50)));
  console.log();

  if (totalIssues === 0) {
    console.log(chalk.green.bold("  ✔  No issues found."));
  } else {
    if (securityIssues.length > 0) {
      console.log(
        chalk.red.bold(`  ✖  Security issues:      ${securityIssues.length}`)
      );
    }
    if (hallucinationIssues.length > 0) {
      console.log(
        chalk.yellow.bold(`  ✖  Hallucination issues:  ${hallucinationIssues.length}`)
      );
    }
    console.log();
    console.log(chalk.bold(`  Total: ${totalIssues} issue${totalIssues !== 1 ? "s" : ""}`));
  }

  console.log();
}

export function printFatalError(message: string): void {
  console.error(chalk.red.bold("\n✖  Error: ") + message);
}
