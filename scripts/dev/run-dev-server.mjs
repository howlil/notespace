/** Build and supervise the local Go dev server so shutdown never orphans notespace.exe on port 8080. */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const serverDir = join(repoRoot, "apps", "server");
const binDir = join(repoRoot, "bin");
const binPath = join(binDir, process.platform === "win32" ? "notespace-dev.exe" : "notespace-dev");

function stopStaleWindowsDevServers() {
  if (process.platform !== "win32") return;
  const escapedBin = binPath.replaceAll("'", "''");
  const script = `
    $target = '${escapedBin}'
    Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -and (
        $_.ExecutablePath.Equals($target, [System.StringComparison]::OrdinalIgnoreCase) -or
        ($_.Name -eq 'notespace.exe' -and $_.ExecutablePath -match '\\\\go-build\\\\.*\\\\notespace\\.exe$')
      )
    } | ForEach-Object {
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
  `;
  try {
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore" });
  } catch {
    // Best-effort stale cleanup; if port is still busy, Go server bind reports the real error.
  }
}

mkdirSync(binDir, { recursive: true });
stopStaleWindowsDevServers();
execFileSync("go", ["build", "-o", binPath, "./cmd/notespace"], { cwd: serverDir, stdio: "inherit" });

const child = spawn(binPath, [], {
  cwd: serverDir,
  stdio: "inherit",
  env: process.env,
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (child.exitCode === null && child.signalCode === null && child.pid) {
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        child.kill(signal);
      }
    } catch {
      // Child already exited.
    }
  }
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => shutdown(signal));
}

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
