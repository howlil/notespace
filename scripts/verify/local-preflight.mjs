// Changed-path local preflight runner mirroring CI lane selection (ci-plan.mjs).
// Tier 1 (--mode push): fast static/unit checks for affected lanes only.
// Tier 2 (--mode merge): adds affected browser E2E, SQLite upgrade preservation highlight,
// and Rust shell tests when desktop shell paths change.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { LANES, selectLanes } from "./ci-plan.mjs";
import { affectedBrowserSuites } from "./browser-proof-policy.mjs";
import { discoverBrowserSuites } from "./browser-discovery.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const VALID_MODES = new Set(["push", "merge"]);
const POLICY_TEST_DIRS = ["scripts/release", "scripts/assets", "scripts/verify", "scripts/dev"];
const STORAGE_PREFIXES = [
  "apps/server/internal/infra/sqlite/",
  "apps/server/internal/infra/store/",
];
const DESKTOP_SHELL_PREFIXES = [
  "apps/desktop/",
  "apps/web/src/platform/desktop/",
];

const toPosix = (value) => value.replaceAll("\\", "/").replace(/^\.\//, "");

export function normalizeChangedPaths(paths) {
  if (!Array.isArray(paths)) return [];
  const seen = new Set();
  const normalized = [];
  for (const raw of paths) {
    if (typeof raw !== "string") continue;
    const path = toPosix(raw.trim());
    if (!path || seen.has(path)) continue;
    seen.add(path);
    normalized.push(path);
  }
  return normalized;
}

export function discoverTestFiles(rootDir, directories) {
  const files = [];
  for (const dir of directories) {
    const absDir = resolve(rootDir, dir);
    if (!existsSync(absDir)) continue;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".test.mjs")) {
        files.push(toPosix(join(dir, entry.name)));
      }
    }
  }
  return files.sort();
}

export function discoverAllE2ESuites(rootDir = ROOT) {
  const e2eDir = join(rootDir, "tests", "e2e");
  if (!existsSync(e2eDir)) return [];
  return discoverBrowserSuites(e2eDir).map((file) => toPosix(relative(e2eDir, file)));
}

export function parsePreflightArgs(argv) {
  const options = {
    mode: "push",
    base: null,
    dryRun: false,
    committedOnly: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--committed-only") {
      options.committedOnly = true;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      const value = arg.includes("=") ? arg.slice("--mode=".length) : argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --mode (expected push or merge)");
      }
      if (!VALID_MODES.has(value)) {
        throw new Error(`Invalid --mode value: ${value} (expected push or merge)`);
      }
      options.mode = value;
      continue;
    }
    if (arg === "--base" || arg.startsWith("--base=")) {
      const value = arg.includes("=") ? arg.slice("--base=".length) : argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --base");
      }
      options.base = value;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return options;
}

function resolveAffectedE2ESuites(paths, allE2ESuites) {
  const selected = new Set();
  for (const path of paths) {
    const suites = affectedBrowserSuites(path, allE2ESuites);
    if (suites === null) {
      return { fullFallback: true, suites: [...allE2ESuites] };
    }
    for (const suite of suites) selected.add(suite);
  }
  return { fullFallback: false, suites: [...selected].sort() };
}

export function planLocalPreflight(
  paths,
  {
    mode = "push",
    hasGcc = false,
    hasPython = false,
    hasPyYaml = false,
    pythonCmd = "python",
    allE2ESuites = [],
    policyTestFiles = null,
    landingTestFiles = null,
    changedFilesPath = "<temp-changed-files.json>",
  } = {},
) {
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid preflight mode: ${mode} (expected push or merge)`);
  }

  const normalizedPaths = normalizeChangedPaths(paths);
  const emptyLanes = Object.fromEntries(LANES.map((lane) => [lane, false]));

  if (normalizedPaths.length === 0) {
    return {
      lanes: emptyLanes,
      steps: [],
      notes: ["No changed files detected; no executable lanes are affected."],
    };
  }

  const lanes = selectLanes("pull_request", normalizedPaths);
  const activeLanes = LANES.filter((lane) => lanes[lane]);
  if (activeLanes.length === 0) {
    return {
      lanes,
      steps: [],
      notes: ["Docs-only diff; no executable lanes are affected."],
    };
  }

  const steps = [];
  const notes = [];

  if (lanes["release-policy"]) {
    const resolvedPolicyTests = Array.isArray(policyTestFiles)
      ? policyTestFiles
      : discoverTestFiles(ROOT, POLICY_TEST_DIRS);
    if (resolvedPolicyTests.length > 0) {
      steps.push({
        id: "release-policy:node-tests",
        label: `Release & verify script tests (${resolvedPolicyTests.length} files)`,
        cwd: ".",
        cmd: "node",
        args: ["--test", ...resolvedPolicyTests],
      });
    } else {
      notes.push("No script *.test.mjs files found for release-policy lane.");
    }

    if (hasPython) {
      steps.push({
        id: "release-policy:upgrade-inventory",
        label: "Desktop upgrade inventory Python tests",
        cwd: ".",
        cmd: pythonCmd,
        args: ["scripts/verify/test-desktop-upgrade-inventory.py"],
      });
      if (hasPyYaml) {
        steps.push({
          id: "release-policy:workflow-yaml",
          label: "GitHub workflow YAML policy tests",
          cwd: ".",
          cmd: pythonCmd,
          args: ["scripts/verify/test-desktop-workflow-yaml.py"],
        });
      } else {
        notes.push("Skipped scripts/verify/test-desktop-workflow-yaml.py because Python/PyYAML is unavailable (runs on Linux CI).");
      }
    } else {
      notes.push("Skipped scripts/verify/test-desktop-upgrade-inventory.py and scripts/verify/test-desktop-workflow-yaml.py because Python/PyYAML is unavailable (runs on Linux CI).");
    }
  }

  if (lanes.web) {
    steps.push(
      {
        id: "web:typecheck",
        label: "Web typecheck",
        cwd: ".",
        cmd: "bun",
        args: ["run", "typecheck"],
      },
      {
        id: "web:lint",
        label: "ESLint",
        cwd: ".",
        cmd: "bun",
        args: ["run", "lint"],
      },
      {
        id: "web:test",
        label: "Web unit tests",
        cwd: ".",
        cmd: "bun",
        args: ["run", "test"],
      },
    );
  }

  if (lanes.server) {
    steps.push(
      {
        id: "server:gofmt",
        label: "Go formatting check",
        cwd: ".",
        cmd: "node",
        args: ["scripts/verify/check-gofmt.mjs"],
      },
      {
        id: "server:vet",
        label: "Go vet",
        cwd: "apps/server",
        cmd: "go",
        args: ["vet", "./..."],
      },
    );

    if (hasGcc) {
      steps.push({
        id: "server:test",
        label: "Go tests (-race)",
        cwd: "apps/server",
        cmd: "go",
        args: ["test", "-race", "./..."],
      });
    } else {
      steps.push({
        id: "server:test",
        label: "Go tests (-count=1)",
        cwd: "apps/server",
        cmd: "go",
        args: ["test", "-count=1", "./..."],
      });
      notes.push("Go tests run with -count=1 instead of -race because gcc was not detected; -race requires a C compiler (gcc) on Windows and runs on Linux CI.");
    }
  }

  if (lanes.landing) {
    steps.push({
      id: "landing:build",
      label: "Landing Astro build",
      cwd: ".",
      cmd: "bun",
      args: ["run", "--cwd", "landing", "build"],
    });
    const resolvedLandingTests = Array.isArray(landingTestFiles)
      ? landingTestFiles
      : discoverTestFiles(ROOT, ["landing/tests"]);
    if (resolvedLandingTests.length > 0) {
      steps.push({
        id: "landing:test",
        label: `Landing contract tests (${resolvedLandingTests.length} files)`,
        cwd: ".",
        cmd: "node",
        args: ["--test", ...resolvedLandingTests],
      });
    }
  }

  if (mode === "push") {
    const deferred = ["browser", "desktop", "compose"].filter((lane) => lanes[lane]);
    if (deferred.length > 0) {
      notes.push(`Push mode (Tier 1) defers heavy lanes (${deferred.join(", ")}); run --mode merge before merging or rely on CI.`);
    }
    return { lanes, steps, notes };
  }

  // Tier 2 (merge mode) additions
  const touchesStorage = normalizedPaths.some((path) => STORAGE_PREFIXES.some((prefix) => path.startsWith(prefix)));
  if (touchesStorage) {
    if (steps.some((step) => step.id === "server:test")) {
      notes.push("SQLite/store paths changed: full Go test suite covers TestUpgradePreservation.");
    } else {
      steps.push({
        id: "server:upgrade-preservation",
        label: "SQLite upgrade preservation tests",
        cwd: "apps/server",
        cmd: "go",
        args: ["test", "-count=1", "./internal/infra/sqlite/migrations", "-run", "TestUpgradePreservation"],
      });
    }
  }

  if (lanes.browser) {
    const affected = resolveAffectedE2ESuites(normalizedPaths, allE2ESuites);
    if (affected.fullFallback) {
      const countText = allE2ESuites.length > 0 ? ` (${allE2ESuites.length} suites)` : "";
      notes.push(`Browser E2E (merge): shared/unmapped change requires full affected browser regression${countText}.`);
    } else {
      notes.push(`Browser E2E (merge): ${affected.suites.length} affected suite(s) + P0 risk smoke.`);
    }

    steps.push(
      {
        id: "browser:build-web",
        label: "Build web production assets for browser E2E",
        cwd: ".",
        cmd: "bun",
        args: ["run", "--filter", "@notespace/web", "build"],
      },
      {
        id: "browser:e2e",
        label: "Affected browser E2E proof",
        cwd: ".",
        cmd: "node",
        args: ["scripts/verify/browser-e2e.mjs", "--mode", "affected", "--changed-files", changedFilesPath],
      },
    );
  }

  const touchesDesktopShell = normalizedPaths.some((path) => DESKTOP_SHELL_PREFIXES.some((prefix) => path.startsWith(prefix)));
  if (lanes.desktop && touchesDesktopShell) {
    steps.push({
      id: "desktop:cargo-test",
      label: "Desktop Rust shell tests",
      cwd: ".",
      cmd: "cargo",
      args: ["test", "--manifest-path", "apps/desktop/src-tauri/Cargo.toml", "--locked"],
    });
    notes.push("Desktop shell changed: run `task desktop:check` for full native WebView2 verification.");
  } else if (lanes.desktop) {
    notes.push("Desktop lane selected indirectly; run `task desktop:check` if native WebView2 verification is needed locally.");
  }

  if (lanes.compose) {
    notes.push("Compose lane is verified in CI (or locally via `docker compose`).");
  }

  return { lanes, steps, notes };
}

function gitRaw(args, rootDir = ROOT) {
  return execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function gitRefExists(ref, rootDir = ROOT) {
  const res = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
    cwd: rootDir,
    stdio: "ignore",
  });
  return res.status === 0;
}

export function resolveBaseRef(requestedBase, rootDir = ROOT) {
  if (requestedBase) {
    if (!gitRefExists(requestedBase, rootDir)) {
      throw new Error(`Base ref does not exist: ${requestedBase}`);
    }
    return requestedBase;
  }
  if (gitRefExists("origin/master", rootDir)) return "origin/master";
  if (gitRefExists("master", rootDir)) return "master";
  throw new Error("Could not auto-detect base ref (tried origin/master and master); pass --base <ref>");
}

export function collectChangedPaths({ base, committedOnly = false, rootDir = ROOT }) {
  const splitNul = (output) => output.split("\0").filter(Boolean);
  const paths = [...splitNul(gitRaw(["diff", "--name-only", "-z", "--no-renames", `${base}...HEAD`, "--"], rootDir))];

  if (!committedOnly) {
    paths.push(
      ...splitNul(gitRaw(["diff", "--name-only", "-z", "--no-renames", "--"], rootDir)),
      ...splitNul(gitRaw(["diff", "--cached", "--name-only", "-z", "--no-renames", "--"], rootDir)),
      ...splitNul(gitRaw(["ls-files", "--others", "--exclude-standard", "-z"], rootDir)),
    );
  }

  return normalizeChangedPaths(paths);
}

export function detectLocalTooling() {
  const gccProbe = spawnSync("gcc", ["--version"], { stdio: "ignore" });
  const hasGcc = !gccProbe.error && gccProbe.status === 0;

  // Prefer `python` before `python3` on Windows to avoid hitting the Store alias stub first.
  const pythonCandidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  let pythonCmd = "python";
  let hasPython = false;
  for (const candidate of pythonCandidates) {
    const probe = spawnSync(
      candidate,
      ["-c", "import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)"],
      { stdio: "ignore" },
    );
    if (!probe.error && probe.status === 0) {
      hasPython = true;
      pythonCmd = candidate;
      break;
    }
  }

  let hasPyYaml = false;
  if (hasPython) {
    const yamlProbe = spawnSync(pythonCmd, ["-c", "import yaml"], { stdio: "ignore" });
    hasPyYaml = !yamlProbe.error && yamlProbe.status === 0;
  }

  return { hasGcc, hasPython, hasPyYaml, pythonCmd };
}

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatStepCommand(step) {
  const args = step.args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");
  const command = args ? `${step.cmd} ${args}` : step.cmd;
  return step.cwd && step.cwd !== "." ? `(${step.cwd}) ${command}` : command;
}

function runStep(step, rootDir = ROOT) {
  const cwd = resolve(rootDir, step.cwd || ".");
  const executable = step.cmd === "node" ? process.execPath : step.cmd;
  const startedAt = Date.now();

  console.log(`\n==> [${step.id}] ${step.label}`);
  console.log(`    $ ${formatStepCommand(step)}`);

  const result = spawnSync(executable, step.args, {
    cwd,
    stdio: "inherit",
  });
  const elapsedMs = Date.now() - startedAt;

  if (result.error) {
    console.error(`FAIL [${step.id}] after ${formatDuration(elapsedMs)}: ${result.error.message}`);
    return 1;
  }
  if ((result.status ?? 1) !== 0) {
    console.error(`FAIL [${step.id}] exited with code ${result.status ?? 1} after ${formatDuration(elapsedMs)}`);
    return result.status ?? 1;
  }
  console.log(`PASS [${step.id}] (${formatDuration(elapsedMs)})`);
  return 0;
}

function printUsage() {
  console.log([
    "Usage: node scripts/verify/local-preflight.mjs [options]",
    "",
    "Options:",
    "  --mode <push|merge>   Preflight tier (default: push)",
    "  --base <ref>          Base git ref (default: origin/master, fallback: master)",
    "  --dry-run             Print planned steps without running them",
    "  --committed-only      Diff only <base>...HEAD (ignore unstaged/untracked files)",
    "  -h, --help            Show this help message",
  ].join("\n"));
}

function main(argv) {
  const options = parsePreflightArgs(argv);
  if (options.help) {
    printUsage();
    return 0;
  }

  const base = resolveBaseRef(options.base, ROOT);
  const paths = collectChangedPaths({ base, committedOnly: options.committedOnly, rootDir: ROOT });
  const tooling = detectLocalTooling();
  const allE2ESuites = discoverAllE2ESuites(ROOT);

  let tempDir = null;
  let changedFilesPath = "<temp-changed-files.json>";
  try {
    const initialPlan = planLocalPreflight(paths, {
      mode: options.mode,
      ...tooling,
      allE2ESuites,
      changedFilesPath,
    });

    const needsChangedFilesArg = !options.dryRun && initialPlan.steps.some((step) => step.id === "browser:e2e");
    if (needsChangedFilesArg) {
      tempDir = mkdtempSync(join(tmpdir(), "notespace-preflight-"));
      changedFilesPath = join(tempDir, "changed-files.json");
      writeFileSync(changedFilesPath, JSON.stringify(paths), "utf8");
    }

    const plan = needsChangedFilesArg
      ? planLocalPreflight(paths, { mode: options.mode, ...tooling, allE2ESuites, changedFilesPath })
      : initialPlan;

    const selectedLanes = LANES.filter((lane) => plan.lanes[lane]);
    console.log(`Local preflight (${options.mode}${options.dryRun ? ", dry-run" : ""})`);
    console.log(`Base ref: ${base}${options.committedOnly ? " (committed only)" : " (+ working tree)"}`);
    console.log(`Changed files: ${paths.length}`);
    console.log(`Selected lanes: ${selectedLanes.length ? selectedLanes.join(", ") : "none"}`);
    console.log(`Planned steps: ${plan.steps.length}`);

    for (const [index, step] of plan.steps.entries()) {
      console.log(`  ${index + 1}. [${step.id}] ${step.label}`);
      console.log(`     ${formatStepCommand(step)}`);
    }

    if (plan.notes.length > 0) {
      console.log("Notes:");
      for (const note of plan.notes) {
        console.log(`  - ${note}`);
      }
    }

    if (options.dryRun || plan.steps.length === 0) {
      return 0;
    }

    const totalStartedAt = Date.now();
    for (const step of plan.steps) {
      const code = runStep(step, ROOT);
      if (code !== 0) {
        console.error(`\nLocal preflight failed after ${formatDuration(Date.now() - totalStartedAt)}.`);
        return code;
      }
    }

    console.log(`\nLocal preflight passed (${plan.steps.length} step(s) in ${formatDuration(Date.now() - totalStartedAt)}).`);
    return 0;
  } finally {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`Local preflight error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
