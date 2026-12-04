// Read-only local release preflight verifier.
// Validates git cleanliness, origin/master alignment, exact-HEAD CI proof, and
// SemVer/tag readiness, then prints the exact copy-pasteable `gh workflow run`
// command without ever triggering a release.
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { resolveDesktopVersion } from "./resolve-desktop-release-version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const VALID_MODES = new Set(["desktop-stable", "desktop-stable-resume", "image"]);
const VALID_BUMPS = new Set(["patch", "minor", "major"]);
const FULL_SHA = /^[a-f0-9]{40}$/;
const EXACT_STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REPO_PATTERN = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/i;

export function parseGitHubRepo(remoteUrl) {
  if (typeof remoteUrl !== "string") return null;
  const trimmed = remoteUrl.trim();
  const match = trimmed.match(/github\.com[:/]([a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*?)(?:\.git)?\/?$/i);
  return match ? match[1] : null;
}

export function parseRemoteTags(lsRemoteOutput) {
  const tags = {};
  const dereferenced = new Set();
  if (typeof lsRemoteOutput !== "string") return tags;

  for (const line of lsRemoteOutput.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/);
    if (!sha || !ref || !ref.startsWith("refs/tags/")) continue;
    const rawName = ref.slice("refs/tags/".length);
    if (rawName.endsWith("^{}")) {
      const name = rawName.slice(0, -3);
      tags[name] = sha;
      dereferenced.add(name);
    } else if (!dereferenced.has(rawName)) {
      tags[rawName] = sha;
    }
  }
  return tags;
}

function normalizeRemoteTags(remoteTags) {
  const tagMap = new Map();
  if (Array.isArray(remoteTags)) {
    for (const item of remoteTags) {
      if (typeof item === "string" && item.trim()) {
        tagMap.set(item.trim(), null);
      } else if (item && typeof item === "object" && typeof item.tag === "string" && item.tag.trim()) {
        tagMap.set(item.tag.trim(), typeof item.sha === "string" ? item.sha.trim() : null);
      }
    }
    return tagMap;
  }
  if (remoteTags instanceof Map) {
    for (const [tag, sha] of remoteTags.entries()) {
      if (typeof tag === "string" && tag.trim()) {
        tagMap.set(tag.trim(), typeof sha === "string" ? sha.trim() : null);
      }
    }
    return tagMap;
  }
  if (remoteTags && typeof remoteTags === "object") {
    for (const [tag, sha] of Object.entries(remoteTags)) {
      if (tag.trim()) {
        tagMap.set(tag.trim(), typeof sha === "string" ? sha.trim() : null);
      }
    }
  }
  return tagMap;
}

function ciTargetForMode(mode) {
  return mode === "image" ? "image" : "desktop";
}

function buildDispatchCommand({ mode, bump, version }) {
  const parts = ["gh", "workflow", "run", "release.yml", "--ref", "master", "-f", `mode=${mode}`];
  if (mode === "desktop-stable") {
    if (version) {
      parts.push("-f", `version=${version}`);
    } else {
      parts.push("-f", `bump=${bump}`);
    }
  } else if (version) {
    parts.push("-f", `version=${version}`);
  }
  return parts.join(" ");
}

function validateInputs({ mode, bump, version }) {
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid release mode: ${mode} (expected desktop-stable, desktop-stable-resume, or image)`);
  }
  if (!VALID_BUMPS.has(bump)) {
    throw new Error(`Invalid release bump: ${bump} (expected patch, minor, or major)`);
  }
  if (typeof version !== "string") {
    throw new Error("Expected version to be a string");
  }
  if (mode !== "desktop-stable" && bump !== "patch") {
    throw new Error(`--bump applies only to desktop-stable (got mode=${mode}, bump=${bump})`);
  }

  if (mode === "desktop-stable") {
    if (version.trim()) {
      // Reuse SemVer validation from resolveDesktopVersion before checking collisions.
      resolveDesktopVersion([], { requestedVersion: version });
    }
    return;
  }

  if (mode === "desktop-stable-resume") {
    if (!EXACT_STABLE_TAG.test(version) || version.trim() !== version) {
      throw new Error("desktop-stable-resume requires an explicit stable tag (vMAJOR.MINOR.PATCH)");
    }
    return;
  }

  if (mode === "image") {
    if (version && (!EXACT_STABLE_TAG.test(version) || version.trim() !== version)) {
      throw new Error("image --version must be an exact stable tag (vMAJOR.MINOR.PATCH)");
    }
  }
}

export function evaluateLocalReleaseReadiness({
  mode = "desktop-stable",
  branch = "",
  dirtyCount = 0,
  headSha = "",
  originMasterSha = "",
  localMasterSha = "",
  ciPassed = false,
  ciSource = "",
  ciDetail = "",
  nextTag = "",
  remoteTags = [],
  existingReleases = [],
  bump = "patch",
  version = "",
} = {}) {
  validateInputs({ mode, bump, version });

  const target = ciTargetForMode(mode);
  const checks = [];
  const warnings = [];
  const errors = [];

  const failCheck = (name, detail) => {
    checks.push({ name, ok: false, detail });
    errors.push(detail);
  };
  const passCheck = (name, detail) => {
    checks.push({ name, ok: true, detail });
  };

  // 1. Clean working tree
  if (Number.isInteger(dirtyCount) && dirtyCount === 0) {
    passCheck("working-tree", "Working tree is clean.");
  } else {
    const count = Number.isInteger(dirtyCount) && dirtyCount > 0 ? dirtyCount : "unknown";
    const detail = `Working tree is dirty (${count} uncommitted change(s)); commit or stash local changes before releasing.`;
    failCheck("working-tree", detail);
    warnings.push(detail);
  }

  // 2. origin/master SHA and local branch sync
  const hasOriginMaster = FULL_SHA.test(originMasterSha);
  if (!hasOriginMaster) {
    failCheck("origin-master", "Could not read a valid 40-char origin/master SHA (run `git fetch origin master`).");
  } else {
    passCheck("origin-master", `origin/master is at ${originMasterSha.slice(0, 12)} (${originMasterSha}).`);
  }

  if (hasOriginMaster) {
    const hasHead = FULL_SHA.test(headSha);
    const hasLocalMaster = FULL_SHA.test(localMasterSha);
    if (branch === "master") {
      if (hasHead && headSha !== originMasterSha) {
        failCheck(
          "branch-sync",
          `Local master (${headSha.slice(0, 12)}) does not match origin/master (${originMasterSha.slice(0, 12)}); sync master before releasing.`,
        );
      } else {
        passCheck("branch-sync", "Local master matches origin/master.");
      }
    } else {
      const branchLabel = branch || "detached HEAD";
      const aheadNote = hasHead && headSha !== originMasterSha
        ? `Local branch '${branchLabel}' (${headSha.slice(0, 12)}) differs from origin/master (${originMasterSha.slice(0, 12)}). `
        : `Currently on branch '${branchLabel}' instead of master. `;
      const localMasterNote = hasLocalMaster && localMasterSha !== originMasterSha
        ? `Local master (${localMasterSha.slice(0, 12)}) also differs from origin/master. `
        : "";
      const warning = `${aheadNote}${localMasterNote}Dispatching --ref master will release origin/master, not uncommitted or unmerged local branch commits.`;
      warnings.push(warning);
      passCheck("branch-sync", warning);
    }
  }

  // 3. Exact-HEAD origin/master CI proof
  if (ciPassed) {
    const sourceSuffix = ciSource ? ` via ${ciSource}` : "";
    passCheck("exact-head-ci", `Exact-HEAD origin/master CI passed for target '${target}'${sourceSuffix}.`);
  } else {
    const detail = ciDetail
      || `Exact-HEAD origin/master CI for target '${target}' has not passed; wait for master CI or run: gh workflow run ci.yml --ref master -f candidate_target=${target}`;
    failCheck("exact-head-ci", detail);
  }

  // 4. Version / tag & release immutability readiness
  const tagMap = normalizeRemoteTags(remoteTags);
  const remoteTagNames = [...tagMap.keys()];
  const releases = Array.isArray(existingReleases) ? existingReleases : [];
  let resolvedTag = "";

  if (mode === "desktop-stable") {
    try {
      const candidateTag = nextTag
        ? nextTag.trim()
        : resolveDesktopVersion(releases, {
          bump,
          requestedVersion: version,
          existingTags: remoteTagNames,
        });

      if (!EXACT_STABLE_TAG.test(candidateTag)) {
        throw new Error(`Resolved tag is not a valid stable SemVer tag: ${candidateTag}`);
      }
      if (tagMap.has(candidateTag)) {
        throw new Error(`Tag ${candidateTag} already exists on origin; choose a newer version.`);
      }
      if (releases.some((release) => release && release.tagName === candidateTag)) {
        throw new Error(`GitHub Release ${candidateTag} already exists; immutable release policy forbids overwriting.`);
      }
      resolvedTag = candidateTag;
      passCheck("version-readiness", `Next stable desktop tag resolved to ${resolvedTag} with no remote tag or release collision.`);
    } catch (error) {
      failCheck("version-readiness", error instanceof Error ? error.message : String(error));
    }
  } else if (mode === "desktop-stable-resume") {
    resolvedTag = version;
    const tagExists = tagMap.has(version);
    const tagSha = tagMap.get(version);
    const releaseExists = releases.some((release) => release && release.tagName === version);

    if (!tagExists) {
      failCheck("version-readiness", `Tag ${version} does not exist on origin; cannot resume desktop release.`);
    } else if (!hasOriginMaster || !FULL_SHA.test(tagSha ?? "") || tagSha !== originMasterSha) {
      failCheck(
        "version-readiness",
        `Tag ${version} (${tagSha ? tagSha.slice(0, 12) : "unverified SHA"}) does not point to origin/master (${hasOriginMaster ? originMasterSha.slice(0, 12) : "unknown"}).`,
      );
    } else if (releaseExists) {
      failCheck("version-readiness", `GitHub Release ${version} already exists; cannot resume an already-published release.`);
    } else {
      passCheck("version-readiness", `Tag ${version} points to origin/master and has no published GitHub Release yet.`);
    }
  } else if (mode === "image") {
    if (!version) {
      passCheck("version-readiness", "No --version tag specified; image workflow will publish a SHA-tagged GHCR image from origin/master.");
    } else {
      resolvedTag = version;
      const tagExists = tagMap.has(version);
      const tagSha = tagMap.get(version);
      if (!tagExists) {
        failCheck("version-readiness", `Image source tag ${version} does not exist on origin.`);
      } else if (!hasOriginMaster || !FULL_SHA.test(tagSha ?? "") || tagSha !== originMasterSha) {
        failCheck(
          "version-readiness",
          `Image source tag ${version} (${tagSha ? tagSha.slice(0, 12) : "unverified SHA"}) does not point to origin/master (${hasOriginMaster ? originMasterSha.slice(0, 12) : "unknown"}).`,
        );
      } else {
        passCheck("version-readiness", `Image source tag ${version} exists and points to origin/master.`);
      }
    }
  }

  const command = buildDispatchCommand({ mode, bump, version: version.trim() });

  return {
    ready: errors.length === 0,
    mode,
    target,
    resolvedTag,
    checks,
    warnings,
    errors,
    command,
  };
}

export function parseReleasePreflightArgs(argv) {
  const options = {
    mode: "desktop-stable",
    bump: "patch",
    version: "",
    repo: "",
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--mode" || arg.startsWith("--mode=")) {
      const value = arg.includes("=") ? arg.slice("--mode=".length) : argv[++i];
      if (!value || value.startsWith("--")) throw new Error("Missing value for --mode");
      options.mode = value;
      continue;
    }
    if (arg === "--bump" || arg.startsWith("--bump=")) {
      const value = arg.includes("=") ? arg.slice("--bump=".length) : argv[++i];
      if (!value || value.startsWith("--")) throw new Error("Missing value for --bump");
      options.bump = value;
      continue;
    }
    if (arg === "--version" || arg.startsWith("--version=")) {
      const value = arg.includes("=") ? arg.slice("--version=".length) : argv[++i];
      if (!value || value.startsWith("--")) throw new Error("Missing value for --version");
      options.version = value;
      continue;
    }
    if (arg === "--repo" || arg.startsWith("--repo=")) {
      const value = arg.includes("=") ? arg.slice("--repo=".length) : argv[++i];
      if (!value || value.startsWith("--")) throw new Error("Missing value for --repo");
      if (!REPO_PATTERN.test(value)) throw new Error(`Invalid --repo format: ${value} (expected owner/repo)`);
      options.repo = value;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return options;
}

function gitText(args, rootDir = ROOT) {
  return execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function safeGitText(args, rootDir = ROOT) {
  try {
    return gitText(args, rootDir);
  } catch {
    return "";
  }
}

function resolveOriginMasterSha(rootDir = ROOT) {
  const remoteLine = safeGitText(["ls-remote", "origin", "refs/heads/master"], rootDir);
  if (remoteLine) {
    const [sha] = remoteLine.split(/\s+/);
    if (FULL_SHA.test(sha)) return sha;
  }
  const localTracking = safeGitText(["rev-parse", "--verify", "--quiet", "origin/master"], rootDir);
  return FULL_SHA.test(localTracking) ? localTracking : "";
}

function collectRemoteTags(rootDir = ROOT) {
  let raw;
  try {
    raw = gitText(["ls-remote", "--tags", "origin"], rootDir);
  } catch (error) {
    throw new Error(`Failed to list remote tags from origin: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseRemoteTags(raw);
}

function collectExistingReleases(repo) {
  const result = spawnSync(
    "gh",
    ["release", "list", "--repo", repo, "--limit", "100", "--json", "tagName,isDraft,isPrerelease"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  if (result.error) {
    throw new Error(`Failed to invoke gh release list: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`gh release list failed: ${(result.stderr || result.stdout || "").trim()}`);
  }
  return JSON.parse(result.stdout || "[]");
}

function checkExactHeadCi({ originMasterSha, target, repo }) {
  if (!FULL_SHA.test(originMasterSha)) {
    return {
      ciPassed: false,
      ciSource: "",
      ciDetail: "Skipped exact-HEAD CI check because origin/master SHA is unavailable.",
    };
  }
  const assertScript = resolve(import.meta.dirname, "assert-desktop-release-ci.mjs");
  const result = spawnSync(
    process.execPath,
    [assertScript, "--collect", originMasterSha, "--target", target],
    {
      cwd: ROOT,
      env: { ...process.env, GITHUB_REPOSITORY: repo },
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  if (result.error) {
    return {
      ciPassed: false,
      ciSource: "",
      ciDetail: `Failed to execute CI release check: ${result.error.message}`,
    };
  }
  if (result.status === 0) {
    const out = (result.stdout || "").trim();
    const ciSource = out.includes("candidate /") ? "candidate" : "push";
    return { ciPassed: true, ciSource, ciDetail: out };
  }
  const lines = (result.stderr || result.stdout || "").trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const errorLine = lines.find((line) => /^(?:Assertion)?Error:\s*/.test(line));
  const errDetail = errorLine || lines[0] || "Exact-HEAD CI check failed";
  return { ciPassed: false, ciSource: "", ciDetail: errDetail };
}

function printUsage() {
  console.log([
    "Usage: node scripts/release/local-release-preflight.mjs [options]",
    "",
    "Read-only release preflight check. Never executes `gh workflow run`.",
    "",
    "Options:",
    "  --mode <desktop-stable|desktop-stable-resume|image>  Release mode (default: desktop-stable)",
    "  --bump <patch|minor|major>                           Desktop version bump (default: patch)",
    "  --version <ver>                                      Explicit version or tag",
    "  --repo <owner/repo>                                  GitHub repo (default: origin remote)",
    "  -h, --help                                           Show this help message",
  ].join("\n"));
}

function main(argv) {
  const options = parseReleasePreflightArgs(argv);
  if (options.help) {
    printUsage();
    return 0;
  }

  // Validate mode/bump/version early before network calls.
  validateInputs(options);

  const repo = options.repo || parseGitHubRepo(safeGitText(["remote", "get-url", "origin"], ROOT));
  if (!repo || !REPO_PATTERN.test(repo)) {
    throw new Error("Could not detect GitHub repository from origin remote; pass --repo <owner/repo>");
  }

  const branch = safeGitText(["branch", "--show-current"], ROOT);
  const statusOutput = safeGitText(["status", "--porcelain"], ROOT);
  const dirtyCount = statusOutput ? statusOutput.split(/\r?\n/).filter(Boolean).length : 0;
  const headSha = safeGitText(["rev-parse", "HEAD"], ROOT);
  const localMasterSha = safeGitText(["rev-parse", "--verify", "--quiet", "refs/heads/master"], ROOT);
  const originMasterSha = resolveOriginMasterSha(ROOT);
  const remoteTags = collectRemoteTags(ROOT);
  const existingReleases = collectExistingReleases(repo);
  const target = ciTargetForMode(options.mode);
  const { ciPassed, ciSource, ciDetail } = checkExactHeadCi({ originMasterSha, target, repo });

  const readiness = evaluateLocalReleaseReadiness({
    mode: options.mode,
    branch,
    dirtyCount,
    headSha,
    originMasterSha,
    localMasterSha,
    ciPassed,
    ciSource,
    ciDetail,
    remoteTags,
    existingReleases,
    bump: options.bump,
    version: options.version,
  });

  console.log(`Local release preflight (${readiness.mode} -> target: ${readiness.target})`);
  console.log(`Repository: ${repo}`);
  if (readiness.resolvedTag) {
    console.log(`Target tag: ${readiness.resolvedTag}`);
  }
  console.log("");
  for (const check of readiness.checks) {
    console.log(`  [${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
  }
  if (readiness.warnings.length > 0) {
    console.log("\nWarnings:");
    for (const warning of readiness.warnings) {
      console.log(`  - ${warning}`);
    }
  }
  console.log("");
  if (readiness.ready) {
    console.log("Release preflight PASSED. Run manually when ready:");
    console.log(`  ${readiness.command}`);
    return 0;
  }

  console.error(`Release preflight BLOCKED (${readiness.errors.length} issue(s)).`);
  console.error("Command (do NOT run until blockers above are resolved):");
  console.error(`  ${readiness.command}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`Local release preflight error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
