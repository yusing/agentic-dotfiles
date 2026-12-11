import { spawnSync } from "node:child_process";

function failure(result: { error?: Error; signal: string | null; status: number | null }): string {
  return result.error?.message ?? result.signal ?? `exit ${result.status}`;
}

function gb(bytes: unknown): string {
  return typeof bytes === "number" ? `${(bytes / 1e9).toFixed(2)} GB` : "unknown";
}

// Prunes images unused by any Apple `container` container. Containers (including the
// stopped builder), volumes, and running services are preserved; stopped services are skipped.
export function cleanAppleContainerImages(dryRun: boolean): number {
  const df = spawnSync("container", ["system", "df", "--format", "json"], { encoding: "utf8" });
  if (df.error || df.status !== 0) {
    const reason = (df.stderr ?? "").trim().split("\n")[0] || failure(df);
    console.log(`Skipped Apple container cleanup: services unreachable: ${reason}`);
    return 0;
  }
  if (dryRun) {
    console.log("\nPreview: container system df --format json");
    try {
      const images = (JSON.parse(df.stdout ?? "") as { images?: Record<string, unknown> }).images ?? {};
      console.log(`Apple container Images: ${gb(images.sizeInBytes)} total, ${gb(images.reclaimable)} reclaimable`);
    } catch {
      console.log("Apple container Images: usage unavailable");
    }
    console.log("Would run: container image prune --all (containers, builder, and volumes preserved)");
    return 0;
  }
  console.log("\nRunning: container image prune --all");
  const result = spawnSync("container", ["image", "prune", "--all"], { stdio: "inherit" });
  if (result.error || result.status !== 0) {
    console.error(`Failed: container image prune: ${failure(result)}`);
    return 1;
  }
  return 0;
}
