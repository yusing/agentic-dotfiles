import { spawnSync } from "node:child_process";

interface DockerEndpoint {
  label: string;
  // Empty for the default host (DOCKER_HOST or the current context); `-H` overrides both.
  hostArgs: string[];
}

function failure(result: { error?: Error; signal: string | null; status: number | null }): string {
  return result.error?.message ?? result.signal ?? `exit ${result.status}`;
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

function jsonLines(text: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split("\n").map(row => row.trim()).filter(Boolean)) {
    try { rows.push(JSON.parse(line) as Record<string, unknown>); }
    catch {
      // Ignore non-JSON lines from custom wrappers/mocks.
    }
  }
  return rows;
}

// Running Colima profiles with the Docker runtime, addressed through their own sockets.
function colimaEndpoints(): { endpoints: DockerEndpoint[]; failures: number } {
  const endpoints: DockerEndpoint[] = [];
  const list = spawnSync("colima", ["list", "--json"], { encoding: "utf8" });
  if (list.error || list.status !== 0) {
    if (list.stderr) process.stderr.write(list.stderr);
    console.error(`Failed: colima list: ${failure(list)}`);
    return { endpoints, failures: 1 };
  }
  let failures = 0;
  for (const profile of jsonLines(list.stdout ?? "")) {
    const name = String(profile.name ?? "");
    if (!name) continue;
    if (profile.status !== "Running") {
      console.log(`Skipped Colima profile ${name}: ${String(profile.status ?? "not running").toLowerCase()}.`);
      continue;
    }
    if (profile.runtime !== "docker") {
      console.log(`Skipped Colima profile ${name}: runtime ${String(profile.runtime)} is not Docker.`);
      continue;
    }
    const status = spawnSync("colima", ["status", "-p", name, "--json"], { encoding: "utf8" });
    const socket = status.error || status.status !== 0 ? "" : String(jsonLines(status.stdout ?? "")[0]?.docker_socket ?? "");
    if (!socket) {
      if (status.stderr) process.stderr.write(status.stderr);
      failures++;
      console.error(`Failed: colima status -p ${name}: ${status.error || status.status !== 0 ? failure(status) : "no docker_socket reported"}`);
      continue;
    }
    endpoints.push({ label: `Colima ${name}`, hostArgs: ["-H", socket] });
  }
  return { endpoints, failures };
}

function cleanEndpoint(endpoint: DockerEndpoint, dryRun: boolean): number {
  const docker = (args: string[]) => spawnSync("docker", [...endpoint.hostArgs, ...args], { encoding: "utf8" });
  const display = (args: string[]) => ["docker", ...endpoint.hostArgs, ...args].join(" ");
  if (dryRun) {
    console.log(`\nPreview (${endpoint.label}): ${display(["system", "df", "--format", "'{{json .}}'"])}`);
    const result = docker(["system", "df", "--format", "{{json .}}"]);
    if (result.error || result.status !== 0) {
      if (result.stderr) process.stderr.write(result.stderr);
      console.error(`Failed: docker system df (${endpoint.label}): ${failure(result)}`);
      return 1;
    }
    for (const entry of jsonLines(result.stdout ?? "")) {
      if (entry.Type === "Images" || entry.Type === "Build Cache") {
        console.log(`Docker ${entry.Type}: ${entry.Size ?? "unknown"} total, ${entry.Reclaimable ?? "unknown"} reclaimable`);
      }
    }
    console.log(`Would run: ${display(["image", "prune", "-a", "--force"])} (containers and volumes preserved)`);
    console.log(`Would run: ${display(["builder", "prune", "--force"])}`);
    return 0;
  }
  let failures = 0;
  for (const args of [["image", "prune", "-a", "--force"], ["builder", "prune", "--force"]]) {
    console.log(`\nRunning (${endpoint.label}): ${display(args)}`);
    const result = docker(args);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error || result.status !== 0) {
      failures++;
      console.error(`Failed: docker ${args[0]} prune (${endpoint.label}): ${failure(result)}`);
    }
  }
  return failures;
}

// Prunes unused images and build cache on the default Docker host and on each running Colima
// Docker profile. Unreachable hosts are skipped; a host reached twice is cleaned once.
export function cleanDockerCache(dryRun: boolean, colima: boolean): number {
  let failures = 0;
  const endpoints: DockerEndpoint[] = [{ label: "default host", hostArgs: [] }];
  if (colima) {
    const found = colimaEndpoints();
    failures += found.failures;
    endpoints.push(...found.endpoints);
  }
  const daemons = new Map<string, string>();
  for (const endpoint of endpoints) {
    const probe = spawnSync("docker", [...endpoint.hostArgs, "info", "--format", "{{.ID}}"], { encoding: "utf8" });
    if (probe.error || probe.status !== 0) {
      const reason = firstLine(probe.stderr ?? "") || failure(probe);
      console.log(`Skipped Docker cleanup (${endpoint.label}): daemon unreachable: ${reason}`);
      continue;
    }
    const id = (probe.stdout ?? "").trim();
    const seen = id ? daemons.get(id) : undefined;
    if (seen) {
      console.log(`Skipped Docker cleanup (${endpoint.label}): same daemon as ${seen}.`);
      continue;
    }
    if (id) daemons.set(id, endpoint.label);
    failures += cleanEndpoint(endpoint, dryRun);
  }
  return failures;
}
