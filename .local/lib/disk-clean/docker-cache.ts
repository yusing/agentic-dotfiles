import { spawnSync } from "node:child_process";

export interface DockerCleanupResult {
  skipped?: string;
  failures: number;
}

function daemonUnavailable(stderr: string): boolean {
  return /cannot connect to the docker daemon|is the docker daemon running|permission denied.*docker\.sock|error during connect/i.test(stderr);
}

export function cleanDockerCache(dryRun: boolean): DockerCleanupResult {
  if (dryRun) {
    console.log("\nPreview: docker system df --format '{{json .}}'");
    const result = spawnSync("docker", ["system", "df", "--format", "{{json .}}"], { encoding: "utf8" });
    if (result.error || result.status !== 0) {
      const stderr = result.stderr ?? "";
      if (!result.error && daemonUnavailable(stderr)) {
        console.log("Skipped Docker cleanup: daemon unavailable.");
        return { skipped: "daemon unavailable", failures: 0 };
      }
      if (stderr) process.stderr.write(stderr);
      console.error(`Failed: docker: ${result.error?.message ?? result.signal ?? `exit ${result.status}`}`);
      return { failures: 1 };
    }
    const rows = (result.stdout ?? "").split("\n").map(line => line.trim()).filter(Boolean);
    for (const line of rows) {
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (entry.Type === "Images" || entry.Type === "Build Cache") {
          console.log(`Docker ${entry.Type}: ${entry.Size ?? "unknown"} total, ${entry.Reclaimable ?? "unknown"} reclaimable`);
        }
      } catch {
        // Ignore non-JSON lines from custom wrappers/mocks.
      }
    }
    console.log("Would run: docker image prune -a --force (containers and volumes preserved)");
    console.log("Would run: docker builder prune --force");
    return { failures: 0 };
  }

  let failures = 0;
  const steps: string[][] = [
    ["image", "prune", "-a", "--force"],
    ["builder", "prune", "--force"],
  ];
  for (let i = 0; i < steps.length; i++) {
    const args = steps[i];
    console.log(`\nRunning: docker ${args.join(" ")}`);
    const result = spawnSync("docker", args, { encoding: "utf8" });
    if (result.stdout) process.stdout.write(result.stdout);
    const stderr = result.stderr ?? "";
    if (result.error || result.status !== 0) {
      if (!result.error && daemonUnavailable(stderr)) {
        console.log("Skipped Docker cleanup: daemon unavailable.");
        return { skipped: "daemon unavailable", failures };
      }
      if (stderr) process.stderr.write(stderr);
      failures++;
      console.error(`Failed: docker ${args[0]} prune: ${result.error?.message ?? result.signal ?? `exit ${result.status}`}`);
      continue;
    }
    if (stderr) process.stderr.write(stderr);
  }
  return { failures };
}
