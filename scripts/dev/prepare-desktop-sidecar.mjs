import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "../..");

const TARGET_TRIPLES = Object.freeze({
  "x86_64-pc-windows-msvc": { goos: "windows", goarch: "amd64" },
  "x86_64-pc-windows-gnu": { goos: "windows", goarch: "amd64" },
  "aarch64-pc-windows-msvc": { goos: "windows", goarch: "arm64" },
  "aarch64-pc-windows-gnu": { goos: "windows", goarch: "arm64" },
  "x86_64-unknown-linux-gnu": { goos: "linux", goarch: "amd64" },
  "x86_64-unknown-linux-musl": { goos: "linux", goarch: "amd64" },
  "aarch64-unknown-linux-gnu": { goos: "linux", goarch: "arm64" },
  "aarch64-unknown-linux-musl": { goos: "linux", goarch: "arm64" },
  "x86_64-apple-darwin": { goos: "darwin", goarch: "amd64" },
  "aarch64-apple-darwin": { goos: "darwin", goarch: "arm64" },
});

export function parseTargetOption(argv = process.argv.slice(2), env = process.env) {
  let cliTarget = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Missing value for --target option.");
      }
      cliTarget = next.trim();
      i += 1;
    } else if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length).trim();
      if (!value) {
        throw new Error("Missing value for --target option.");
      }
      cliTarget = value;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }
  if (cliTarget) return cliTarget;
  const envTarget = env?.NOTESPACE_SIDECAR_TARGET?.trim();
  return envTarget || null;
}

export function resolveSidecarBuild(targetTriple, hostPlatform = process.platform, repoRoot = root) {
  const normalized = typeof targetTriple === "string" ? targetTriple.trim() : "";
  if (!normalized) {
    throw new Error("Unable to resolve Rust target triple.");
  }
  const spec = TARGET_TRIPLES[normalized];
  if (!spec) {
    throw new Error(`Unsupported desktop sidecar target triple: ${normalized}`);
  }

  const isWindows = spec.goos === "windows";
  const extension = isWindows ? ".exe" : "";
  const outputPath = join(
    repoRoot,
    "apps",
    "desktop",
    "src-tauri",
    "binaries",
    `notespace-server-${normalized}${extension}`,
  );

  // A Windows console-subsystem Go executable may create a terminal when run
  // from Explorer/GUI hosts. Build the bundled *desktop* sidecar as a GUI
  // executable instead; stdout/stderr/stdin are still piped by Tauri for the
  // readiness, backup, and graceful-shutdown protocols. Browser/CLI server
  // builds remain unchanged.
  const goBuildArgs = ["-C", "apps/server", "build"];
  if (isWindows) {
    goBuildArgs.push("-ldflags", "-H=windowsgui");
  }
  goBuildArgs.push("-o", outputPath, "./cmd/notespace");

  return {
    targetTriple: normalized,
    extension,
    isWindows,
    goos: spec.goos,
    goarch: spec.goarch,
    goBuildArgs,
    goEnv: {
      GOOS: spec.goos,
      GOARCH: spec.goarch,
      CGO_ENABLED: "0",
    },
    outputPath,
    needsChmod: hostPlatform !== "win32" && !isWindows,
  };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const explicitTarget = parseTargetOption(argv, env);
  const targetTriple = explicitTarget ?? execFileSync("rustc", ["--print", "host-tuple"], {
    cwd: root,
    encoding: "utf8",
  }).trim();

  if (!targetTriple) {
    throw new Error("Unable to resolve Rust host target triple.");
  }

  const build = resolveSidecarBuild(targetTriple, process.platform, root);
  mkdirSync(dirname(build.outputPath), { recursive: true });

  const execOptions = { cwd: root, stdio: "inherit" };
  if (explicitTarget) {
    execOptions.env = {
      ...env,
      ...build.goEnv,
    };
  }

  execFileSync("go", build.goBuildArgs, execOptions);

  if (build.needsChmod) {
    chmodSync(build.outputPath, 0o755);
  }

  console.log(`Prepared Notespace sidecar: ${build.outputPath}`);
  return build;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
