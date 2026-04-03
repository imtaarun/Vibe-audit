#!/usr/bin/env node
/**
 * vibe-audit — CLI entrypoint
 * Usage: npx vibe-audit [options] <target-dir>
 */

import { Command } from "commander";
import ora from "ora";
import * as path from "path";
import * as fs from "fs";
import { collectSourceFiles, detectHallucinations } from "./hallucination.js";
import { runSecurityScan } from "./security.js";
import { printReport, printFatalError } from "./reporter.js";

const program = new Command();

program
  .name("vibe-audit")
  .description("Static analysis tool that detects common AI/LLM-generated code problems in JS/TS projects")
  .version("0.1.0")
  .argument("<target>", "Path to the project or directory to scan")
  .option("--no-hallucination", "Skip the API hallucination detector")
  .option("--no-security", "Skip the security anti-pattern scanner")
  .option("-q, --quiet", "Only print the summary, suppress per-finding details")
  .option("--json", "Output results as JSON (implies --quiet for terminal output)")
  .action(async (target: string, options: CliOptions) => {
    const startMs = Date.now();

    const targetDir = path.resolve(target);

    if (!fs.existsSync(targetDir)) {
      printFatalError(`Target path does not exist: ${targetDir}`);
      process.exit(2);
    }

    if (!fs.statSync(targetDir).isDirectory()) {
      printFatalError(`Target must be a directory, got a file: ${targetDir}`);
      process.exit(2);
    }

    let hallucinationIssues: Awaited<ReturnType<typeof detectHallucinations>> = [];

    if (options.hallucination !== false) {
      const spinner = ora("Scanning for API hallucinations…").start();
      try {
        const sourceFiles = collectSourceFiles(targetDir);
        if (sourceFiles.length === 0) {
          spinner.warn("No JS/TS source files found.");
        } else {
          hallucinationIssues = detectHallucinations(targetDir, sourceFiles);
          spinner.succeed(
            `Hallucination scan complete — ${sourceFiles.length} file${sourceFiles.length !== 1 ? "s" : ""} analysed`
          );
        }
      } catch (err: unknown) {
        spinner.fail(`Hallucination scan error: ${(err as Error).message}`);
      }
    }

    let semgrepSkipped = false;
    let semgrepSkipReason: string | undefined;
    let securityIssues: Awaited<ReturnType<typeof runSecurityScan>>["issues"] = [];

    if (options.security !== false) {
      const spinner = ora("Running security scan with Semgrep…").start();
      try {
        const result = await runSecurityScan(targetDir);
        securityIssues = result.issues;
        semgrepSkipped = result.skipped;
        semgrepSkipReason = result.skipReason;

        if (result.skipped) {
          spinner.warn(`Security scan skipped — ${result.skipReason}`);
        } else {
          spinner.succeed(
            `Security scan complete — ${result.issues.length} issue${result.issues.length !== 1 ? "s" : ""} found`
          );
        }
      } catch (err: unknown) {
        spinner.fail(`Security scan error: ${(err as Error).message}`);
        semgrepSkipped = true;
        semgrepSkipReason = (err as Error).message;
      }
    }

    const durationMs = Date.now() - startMs;

    if (options.json) {
      const output = {
        target: targetDir,
        durationMs,
        hallucinations: hallucinationIssues,
        security: securityIssues,
        semgrepSkipped,
        semgrepSkipReason,
      };
      console.log(JSON.stringify(output, null, 2));
    } else {
      printReport(
        {
          hallucinationIssues,
          securityIssues,
          semgrepSkipped,
          semgrepSkipReason,
          targetDir,
          durationMs,
        },
        { quiet: options.quiet }
      );
    }

    const totalIssues = hallucinationIssues.length + securityIssues.length;
    process.exit(totalIssues > 0 ? 1 : 0);
  });

program.parse(process.argv);

interface CliOptions {
  hallucination?: boolean;
  security?: boolean;
  quiet?: boolean;
  json?: boolean;
}
