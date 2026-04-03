# vibe-audit

> _Because your AI-generated code deserves a second opinion._

---

You asked an LLM to write your auth middleware. It looked great. It referenced three methods that don't exist, used `Math.random()` for token generation, and concatenated user input directly into a SQL query. The tests passed because you didn't write any.

**vibe-audit** catches this before it ships.

It's a CLI static analysis tool that runs over JS/TS projects and flags the specific failure modes that AI code assistants produce most often — hallucinated API calls, hardcoded secrets, cryptographically weak patterns, SQL injection, and more.

---

## What it detects

### API Hallucination
LLMs confidently call methods that don't exist in the packages they import. `vibe-audit` builds a TypeScript type program over your project and cross-references every method call against the actual installed type definitions. If the method isn't there, it flags it.

```
● src/auth/token.ts:42:18
  HALLUCINATION [jsonwebtoken]
  Call to 'signAsync' which does not exist in the type definitions of 'jsonwebtoken'
```

### Security Anti-Patterns
Wraps [Semgrep](https://semgrep.dev) with a set of custom rules targeting the exact patterns LLMs get wrong:

| Rule | What it catches |
|------|----------------|
| `llm-eval-usage` | Any call to `eval()` |
| `llm-hardcoded-api-key` | Variables named `apiKey`, `secret`, `token`, etc. assigned a string literal |
| `llm-hardcoded-secret-value` | String values matching AWS/GCP/GitHub/OpenAI key patterns |
| `llm-sql-injection` | SQL queries built with string concatenation or template literals |
| `llm-math-random-security` | `Math.random()` used anywhere |
| `llm-math-random-token` | `Math.random()` assigned to a token/session/key variable |
| `llm-redos-nested-quantifiers` | Regex with nested quantifiers `(a+)+` that can catastrophically backtrack |
| `llm-prototype-pollution` | Direct assignment to `__proto__`, `constructor`, or `prototype` |
| `llm-command-injection-exec` | `exec()`/`execSync()` called with string concatenation |

---

## Installation

### npx (no install needed)
```bash
npx vibe-audit ./src
```

### Global install
```bash
npm install -g vibe-audit
vibe-audit ./src
```

### As a project dev dependency
```bash
npm install --save-dev vibe-audit
```

Then add to your `package.json` scripts:
```json
"scripts": {
  "audit": "vibe-audit ./src"
}
```

---

## Usage

```bash
vibe-audit <target-dir> [options]
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<target-dir>` | Path to the project or directory to scan |

### Options

| Flag | Description |
|------|-------------|
| `--no-hallucination` | Skip the API hallucination detector |
| `--no-security` | Skip the Semgrep security scanner |
| `-q, --quiet` | Print summary only — suppress individual findings |
| `--json` | Output results as JSON (useful for CI pipelines) |
| `-V, --version` | Print version |
| `-h, --help` | Show help |

### Examples

```bash
# Scan the src directory
vibe-audit ./src

# Security scan only
vibe-audit ./src --no-hallucination

# Quiet summary for CI
vibe-audit ./src --quiet

# Pipe JSON output to another tool
vibe-audit ./src --json | jq '.hallucinations'
```

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | No issues found |
| `1` | One or more issues found |
| `2` | Fatal startup error (bad path, missing args) |

Exit code `1` on findings makes `vibe-audit` CI-friendly — add it as a step and the pipeline will fail if issues are introduced.

---

## Security scanner — Semgrep

The security scanner is powered by [Semgrep](https://semgrep.dev), which is an **optional** dependency. If `semgrep` is not on your PATH, `vibe-audit` skips the security scan gracefully with a warning and still runs the hallucination detector.

### Install Semgrep

```bash
# macOS
brew install semgrep

# Linux / WSL
pip install semgrep

# Windows (via pip)
pip install semgrep
```

Verify installation:
```bash
semgrep --version
```

---

## Dev setup

### Prerequisites

- **Node.js** ≥ 18.0.0
- **npm** ≥ 9.0.0
- **Semgrep** (optional — for security scanner)

### Clone and install

```bash
git clone <repo-url>
cd vibe-audit
npm install
```

### Build

Compiles TypeScript from `src/` → `dist/`:

```bash
npm run build
```

### Run without building (ts-node)

```bash
node --loader ts-node/esm src/index.ts ./path/to/project
```

Or use the npm script shorthand:

```bash
npm run dev -- ./path/to/project
```

### Run the compiled CLI locally

```bash
node dist/index.js ./path/to/project
```

### Project structure

```
vibe-audit/
├── src/
│   ├── index.ts          # CLI entrypoint — commander setup, orchestration, exit codes
│   ├── hallucination.ts  # TypeScript Compiler API–based detector
│   ├── security.ts       # Semgrep subprocess wrapper
│   └── reporter.ts       # chalk/terminal output formatting
├── rules/
│   └── llm-security.yaml # Custom Semgrep rules
├── .gitignore
├── CLAUDE.md             # AI assistant context for this repo
├── README.md
├── package.json
└── tsconfig.json
```

### Adding a new Semgrep rule

1. Open [rules/llm-security.yaml](rules/llm-security.yaml)
2. Add a new entry under `rules:`
3. Prefix the `id` with `llm-`
4. Set `severity: ERROR` for security-critical, `WARNING` for code-quality issues
5. Add `metadata.llm-failure-mode` describing the LLM pattern being caught

Rules are picked up automatically — no code changes needed.

### Adding a new detector module

1. Create `src/my-detector.ts` and export an array of issues
2. Import and invoke it in `src/index.ts` inside an `ora` spinner block
3. Extend `ReportInput` in `reporter.ts` and add a rendering section

---

## License

MIT
