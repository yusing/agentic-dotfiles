import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const VERSION = "1.0.0";

export const EXIT_ALL_CLEAR = 0;
export const EXIT_ERROR = 1;
export const EXIT_CHECK_FAILED = 2;
export const EXIT_FINDING = 3;
export const EXIT_CHECK_FAILED_AND_FINDING = 4;
export const EXIT_PR_STATE_CHANGED = 5;
export const EXIT_TIMEOUT = 124;

export interface CliOptions {
  pr?: string;
  repo?: string;
  sha?: string;
  intervalSeconds: number;
  settleSeconds: number;
  timeoutSeconds: number;
  sinceMs?: number;
  ignoreExisting: boolean;
  includeSelf: boolean;
  saveFailedLogs: boolean;
  logDir?: string;
  json: boolean;
  version: boolean;
  help: boolean;
}

export interface PrTarget {
  owner: string;
  name: string;
  number: number;
}

export interface CheckItem {
  kind: "CheckRun" | "StatusContext";
  name: string;
  state: "passed" | "pending" | "failed";
  status: string;
  conclusion: string | null;
  url: string | null;
  detail: string | null;
  logPath?: string;
  logLines?: number;
  logTail?: string;
}

export interface CheckSummary {
  total: number;
  passed: CheckItem[];
  pending: CheckItem[];
  failed: CheckItem[];
}

export interface FindingItem {
  kind: "review_thread" | "review" | "comment";
  id: string;
  databaseId: number | null;
  author: string;
  path?: string | null;
  line?: number | null;
  startLine?: number | null;
  reviewState?: string | null;
  isOutdated?: boolean;
  createdAt: string;
  url: string | null;
  body: string;
}

export interface SnapshotBaseline {
  threadCommentIds: Set<string>;
  reviewIds: Set<string>;
  issueCommentIds: Set<string>;
}

export interface RawCheckNode {
  __typename?: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string | null;
  title?: string | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
  description?: string | null;
}

export interface RawThreadComment {
  id: string;
  databaseId?: number | null;
  author?: { login?: string | null } | null;
  body?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  url?: string | null;
}

export interface RawReviewThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path?: string | null;
  line?: number | null;
  startLine?: number | null;
  comments?: {
    totalCount?: number;
    nodes?: RawThreadComment[];
  } | null;
}

export interface RawReview {
  id: string;
  databaseId?: number | null;
  state?: string | null;
  body?: string | null;
  author?: { login?: string | null } | null;
  submittedAt?: string | null;
  url?: string | null;
}

export interface RawIssueComment {
  id: string;
  databaseId?: number | null;
  body?: string | null;
  author?: { login?: string | null } | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  url?: string | null;
}

export interface PrSnapshot {
  viewerLogin: string;
  owner: string;
  name: string;
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  checks: RawCheckNode[];
  reviewThreads: RawReviewThread[];
  reviews: RawReview[];
  comments: RawIssueComment[];
}

export type WatchEvent =
  | "all_clear"
  | "check_failed"
  | "finding"
  | "check_failed_and_finding"
  | "pr_state_changed"
  | "timeout";

export interface WatchReport {
  event: WatchEvent;
  exitCode: number;
  repo: string;
  number: number;
  url: string;
  state: string;
  watchedSha: string;
  headSha: string;
  elapsedSeconds: number;
  reason?: string;
  checks: {
    total: number;
    passed: number;
    pending: number;
    failed: CheckItem[];
  };
  findings: FindingItem[];
}

const HELP_TEXT = `gh-pr-watch: watch GitHub PR checks and review findings in a single blocking call

Usage: gh-pr-watch [PR] [options]

Arguments:
  PR                       PR number, URL, or branch (defaults to current branch's PR)

Options:
  -R, --repo OWNER/REPO    Target repository (inferred from PR URL or current repo)
      --sha OID            Expected head commit SHA (defaults to PR's initial headRefOid)
      --interval SECONDS   Poll interval in seconds (default: 20, min: 1)
      --settle SECONDS     Quiet window after checks pass before all_clear (default: 60)
      --timeout SECONDS    Max wait in seconds; 0 returns a single snapshot (default: 1800)
      --since ISO          Treat comments/reviews newer than ISO timestamp as new
      --ignore-existing    Ignore unanswered unresolved threads already present at start
      --include-self       Include comments/reviews authored by the authenticated viewer
      --log-dir DIR        Directory for failed Actions job logs (defaults to $SESSION_TMP/gh-pr-watch)
      --no-save-failed-logs Do not fetch/save failed GitHub Actions job logs
      --json               Emit JSON report on stdout
      --version            Print version and exit
  -h, --help               Show this help

Exit codes:
  0    all_clear (checks passed, settle window elapsed, no new/unanswered findings)
  2    check_failed (one or more checks failed)
  3    finding (new or unanswered review thread, review, or PR comment)
  4    check_failed_and_finding (both failed checks and findings present)
  5    pr_state_changed (PR merged/closed or head SHA changed)
  124  timeout (timed out while checks were pending or settling)
  1    usage or API error
`;

const PRIMARY_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      url
      state
      isDraft
      headRefName
      headRefOid
      baseRefName
      commits(last: 1) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              contexts(first: 100) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    status
                    conclusion
                    detailsUrl
                    title
                  }
                  ... on StatusContext {
                    context
                    state
                    targetUrl
                    description
                  }
                }
              }
            }
          }
        }
      }
      reviewThreads(first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          startLine
          comments(last: 10) {
            totalCount
            nodes {
              id
              databaseId
              author { login }
              body
              createdAt
              updatedAt
              url
            }
          }
        }
      }
      reviews(last: 50) {
        nodes {
          id
          databaseId
          state
          body
          author { login }
          submittedAt
          url
        }
      }
      comments(last: 50) {
        nodes {
          id
          databaseId
          body
          author { login }
          createdAt
          updatedAt
          url
        }
      }
    }
  }
}
`;

const CONTEXTS_PAGE_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100, after: $after) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  __typename
                  ... on CheckRun {
                    name
                    status
                    conclusion
                    detailsUrl
                    title
                  }
                  ... on StatusContext {
                    context
                    state
                    targetUrl
                    description
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
`;

const THREADS_PAGE_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          startLine
          comments(last: 10) {
            totalCount
            nodes {
              id
              databaseId
              author { login }
              body
              createdAt
              updatedAt
              url
            }
          }
        }
      }
    }
  }
}
`;

function parseNonNegativeNumber(raw: string, flag: string, min = 0): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`${flag} must be a number >= ${min}, got: ${raw}`);
  }
  return parsed;
}

export function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env): CliOptions {
  const options: CliOptions = {
    intervalSeconds: 20,
    settleSeconds: 60,
    timeoutSeconds: 1800,
    ignoreExisting: false,
    includeSelf: false,
    saveFailedLogs: Boolean(env.SESSION_TMP),
    logDir: env.SESSION_TMP ? join(env.SESSION_TMP, "gh-pr-watch") : undefined,
    json: false,
    version: false,
    help: false,
  };
  let explicitNoSaveLogs = false;
  let explicitLogDir = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      if (i + 1 < argv.length) {
        if (options.pr !== undefined || argv.length > i + 2) {
          throw new Error("expected at most one PR argument");
        }
        options.pr = argv[i + 1];
      }
      break;
    }
    if (arg === "--version") {
      options.version = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg === "--ignore-existing") {
      options.ignoreExisting = true;
      continue;
    }
    if (arg === "--include-self") {
      options.includeSelf = true;
      continue;
    }
    if (arg === "--no-save-failed-logs") {
      explicitNoSaveLogs = true;
      options.saveFailedLogs = false;
      continue;
    }

    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const nextValue = (): string => {
      if (eq >= 0) return arg.slice(eq + 1);
      const val = argv[++i];
      if (val === undefined) throw new Error(`missing value for ${flag}`);
      return val;
    };

    switch (flag) {
      case "-R":
      case "--repo":
        options.repo = nextValue();
        break;
      case "--sha":
        options.sha = nextValue();
        break;
      case "--interval":
        options.intervalSeconds = parseNonNegativeNumber(nextValue(), "--interval", 1);
        break;
      case "--settle":
        options.settleSeconds = parseNonNegativeNumber(nextValue(), "--settle", 0);
        break;
      case "--timeout":
        options.timeoutSeconds = parseNonNegativeNumber(nextValue(), "--timeout", 0);
        break;
      case "--since": {
        const raw = nextValue();
        const ms = Date.parse(raw);
        if (!Number.isFinite(ms)) {
          throw new Error(`--since must be a valid ISO timestamp, got: ${raw}`);
        }
        options.sinceMs = ms;
        break;
      }
      case "--log-dir":
        options.logDir = nextValue();
        explicitLogDir = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`unknown option: ${arg}`);
        }
        if (options.pr !== undefined) {
          throw new Error(`unexpected extra argument: ${arg}`);
        }
        options.pr = arg;
        break;
    }
  }

  if (explicitLogDir && !explicitNoSaveLogs) {
    options.saveFailedLogs = true;
  }
  return options;
}

export function parsePrUrl(url: string): PrTarget | null {
  const match = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(url.trim());
  if (!match) return null;
  return {
    owner: match[1],
    name: match[2],
    number: Number.parseInt(match[3], 10),
  };
}

export function parseRepoSlug(repo: string): { owner: string; name: string } {
  const trimmed = repo.trim().replace(/^https?:\/\/[^/]+\//i, "").replace(/\.git$/i, "");
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(`invalid --repo value (expected OWNER/REPO): ${repo}`);
  }
  return { owner: parts[0], name: parts[1] };
}

export function stripAnsiAndCr(input: string): string {
  // Strip CSI, OSC, and simple 2-byte ANSI escape sequences, then resolve \r redraws per line.
  const noAnsi = input
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "");
  const lines = noAnsi.replace(/\r\n/g, "\n").split("\n");
  return lines
    .map((line) => {
      if (!line.includes("\r")) return line;
      const segments = line.split("\r");
      for (let idx = segments.length - 1; idx >= 0; idx--) {
        if (segments[idx].length > 0) return segments[idx];
      }
      return "";
    })
    .join("\n");
}

export function extractActionsRunInfo(url: string | null | undefined): { runId: string; jobId?: string } | null {
  if (!url) return null;
  const match = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/i.exec(url);
  if (!match) return null;
  return {
    runId: match[1],
    jobId: match[2] || undefined,
  };
}

export function classifyChecks(nodes: RawCheckNode[]): CheckSummary {
  const passed: CheckItem[] = [];
  const pending: CheckItem[] = [];
  const failed: CheckItem[] = [];

  for (const node of nodes) {
    if (!node) continue;
    if (node.__typename === "StatusContext" || (node.context !== undefined && node.name === undefined)) {
      const rawState = (node.state ?? "PENDING").toUpperCase();
      let state: "passed" | "pending" | "failed";
      if (rawState === "SUCCESS") state = "passed";
      else if (rawState === "PENDING" || rawState === "EXPECTED") state = "pending";
      else state = "failed";
      const item: CheckItem = {
        kind: "StatusContext",
        name: node.context ?? "(unnamed status)",
        state,
        status: rawState,
        conclusion: rawState,
        url: node.targetUrl ?? null,
        detail: node.description ?? null,
      };
      if (state === "passed") passed.push(item);
      else if (state === "pending") pending.push(item);
      else failed.push(item);
      continue;
    }

    const rawStatus = (node.status ?? "QUEUED").toUpperCase();
    const rawConclusion = node.conclusion ? node.conclusion.toUpperCase() : null;
    let state: "passed" | "pending" | "failed";
    if (rawStatus !== "COMPLETED") {
      state = "pending";
    } else if (rawConclusion === "SUCCESS" || rawConclusion === "NEUTRAL" || rawConclusion === "SKIPPED") {
      state = "passed";
    } else {
      state = "failed";
    }
    const item: CheckItem = {
      kind: "CheckRun",
      name: node.name ?? "(unnamed check)",
      state,
      status: rawStatus,
      conclusion: rawConclusion,
      url: node.detailsUrl ?? null,
      detail: node.title ?? null,
    };
    if (state === "passed") passed.push(item);
    else if (state === "pending") pending.push(item);
    else failed.push(item);
  }

  return {
    total: passed.length + pending.length + failed.length,
    passed,
    pending,
    failed,
  };
}

export function captureBaseline(snapshot: PrSnapshot): SnapshotBaseline {
  const threadCommentIds = new Set<string>();
  for (const thread of snapshot.reviewThreads) {
    for (const comment of thread.comments?.nodes ?? []) {
      if (comment?.id) threadCommentIds.add(comment.id);
    }
  }
  const reviewIds = new Set<string>();
  for (const review of snapshot.reviews) {
    if (review?.id) reviewIds.add(review.id);
  }
  const issueCommentIds = new Set<string>();
  for (const comment of snapshot.comments) {
    if (comment?.id) issueCommentIds.add(comment.id);
  }
  return { threadCommentIds, reviewIds, issueCommentIds };
}

function isIgnoredAuthor(author: string, viewerLogin: string, includeSelf: boolean): boolean {
  if (includeSelf) return false;
  return author.toLowerCase() === viewerLogin.toLowerCase();
}

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function collectFindings(
  snapshot: PrSnapshot,
  baseline: SnapshotBaseline,
  opts: { sinceMs?: number; ignoreExisting: boolean; includeSelf: boolean },
): FindingItem[] {
  const findings: FindingItem[] = [];

  for (const thread of snapshot.reviewThreads) {
    if (thread.isResolved) continue;
    const comments = thread.comments?.nodes ?? [];
    const last = comments.length > 0 ? comments[comments.length - 1] : undefined;
    if (!last) continue;
    const author = last.author?.login ?? "unknown";
    if (isIgnoredAuthor(author, snapshot.viewerLogin, opts.includeSelf)) continue;

    const isNewComment = !baseline.threadCommentIds.has(last.id);
    const updatedMs = Math.max(parseTimestampMs(last.createdAt), parseTimestampMs(last.updatedAt));
    const afterSince = opts.sinceMs !== undefined && updatedMs > opts.sinceMs;
    const unansweredExisting = !opts.ignoreExisting && opts.sinceMs === undefined && !thread.isOutdated;

    if (isNewComment || afterSince || unansweredExisting) {
      findings.push({
        kind: "review_thread",
        id: thread.id,
        databaseId: last.databaseId ?? null,
        author,
        path: thread.path ?? null,
        line: thread.line ?? null,
        startLine: thread.startLine ?? null,
        isOutdated: thread.isOutdated,
        createdAt: last.updatedAt ?? last.createdAt ?? "",
        url: last.url ?? null,
        body: (last.body ?? "").trim(),
      });
    }
  }

  for (const review of snapshot.reviews) {
    const state = (review.state ?? "").toUpperCase();
    if (state === "PENDING") continue;
    const body = (review.body ?? "").trim();
    if ((state === "COMMENTED" || state === "APPROVED") && body.length === 0) continue;
    const author = review.author?.login ?? "unknown";
    if (isIgnoredAuthor(author, snapshot.viewerLogin, opts.includeSelf)) continue;

    const isNewReview = !baseline.reviewIds.has(review.id);
    const afterSince = opts.sinceMs !== undefined && parseTimestampMs(review.submittedAt) > opts.sinceMs;
    if (isNewReview || afterSince) {
      findings.push({
        kind: "review",
        id: review.id,
        databaseId: review.databaseId ?? null,
        author,
        reviewState: state,
        createdAt: review.submittedAt ?? "",
        url: review.url ?? null,
        body,
      });
    }
  }

  for (const comment of snapshot.comments) {
    const body = (comment.body ?? "").trim();
    if (body.length === 0) continue;
    const author = comment.author?.login ?? "unknown";
    if (isIgnoredAuthor(author, snapshot.viewerLogin, opts.includeSelf)) continue;

    const isNewComment = !baseline.issueCommentIds.has(comment.id);
    const updatedMs = Math.max(parseTimestampMs(comment.createdAt), parseTimestampMs(comment.updatedAt));
    const afterSince = opts.sinceMs !== undefined && updatedMs > opts.sinceMs;
    if (isNewComment || afterSince) {
      findings.push({
        kind: "comment",
        id: comment.id,
        databaseId: comment.databaseId ?? null,
        author,
        createdAt: comment.updatedAt ?? comment.createdAt ?? "",
        url: comment.url ?? null,
        body,
      });
    }
  }

  return findings;
}

export interface EvaluationState {
  watchedSha: string;
  settledSinceMs: number | null;
}

export function evaluateSnapshot(
  snapshot: PrSnapshot,
  baseline: SnapshotBaseline,
  state: EvaluationState,
  nowMs: number,
  startedAtMs: number,
  options: Pick<CliOptions, "settleSeconds" | "timeoutSeconds" | "sinceMs" | "ignoreExisting" | "includeSelf">,
): { done: boolean; report?: WatchReport; summaryLine: string } {
  const repo = `${snapshot.owner}/${snapshot.name}`;
  const elapsedSeconds = Math.round(((nowMs - startedAtMs) / 1000) * 10) / 10;
  const checks = classifyChecks(snapshot.checks);

  const buildReport = (event: WatchEvent, exitCode: number, findings: FindingItem[], reason?: string): WatchReport => ({
    event,
    exitCode,
    repo,
    number: snapshot.number,
    url: snapshot.url,
    state: snapshot.state,
    watchedSha: state.watchedSha,
    headSha: snapshot.headRefOid,
    elapsedSeconds,
    reason,
    checks: {
      total: checks.total,
      passed: checks.passed.length,
      pending: checks.pending.length,
      failed: checks.failed,
    },
    findings,
  });

  if (snapshot.state !== "OPEN") {
    return {
      done: true,
      report: buildReport("pr_state_changed", EXIT_PR_STATE_CHANGED, [], `PR state changed to ${snapshot.state}`),
      summaryLine: `${repo}#${snapshot.number}: state=${snapshot.state}`,
    };
  }
  if (snapshot.headRefOid !== state.watchedSha) {
    return {
      done: true,
      report: buildReport(
        "pr_state_changed",
        EXIT_PR_STATE_CHANGED,
        [],
        `PR head SHA changed from ${state.watchedSha.slice(0, 10)} to ${snapshot.headRefOid.slice(0, 10)}`,
      ),
      summaryLine: `${repo}#${snapshot.number}: head changed`,
    };
  }

  const findings = collectFindings(snapshot, baseline, {
    sinceMs: options.sinceMs,
    ignoreExisting: options.ignoreExisting,
    includeSelf: options.includeSelf,
  });

  if (checks.failed.length > 0 && findings.length > 0) {
    return {
      done: true,
      report: buildReport("check_failed_and_finding", EXIT_CHECK_FAILED_AND_FINDING, findings),
      summaryLine: `${repo}#${snapshot.number}: ${checks.failed.length} failed, ${findings.length} finding(s)`,
    };
  }
  if (checks.failed.length > 0) {
    return {
      done: true,
      report: buildReport("check_failed", EXIT_CHECK_FAILED, findings),
      summaryLine: `${repo}#${snapshot.number}: ${checks.failed.length} check(s) failed`,
    };
  }
  if (findings.length > 0) {
    return {
      done: true,
      report: buildReport("finding", EXIT_FINDING, findings),
      summaryLine: `${repo}#${snapshot.number}: ${findings.length} finding(s)`,
    };
  }

  if (checks.pending.length > 0) {
    state.settledSinceMs = null;
    if (options.timeoutSeconds === 0 || nowMs - startedAtMs >= options.timeoutSeconds * 1000) {
      return {
        done: true,
        report: buildReport(
          "timeout",
          EXIT_TIMEOUT,
          [],
          `${checks.pending.length} check(s) still pending: ${checks.pending.map((c) => c.name).slice(0, 5).join(", ")}`,
        ),
        summaryLine: `${repo}#${snapshot.number}: timed out (${checks.pending.length} pending)`,
      };
    }
    return {
      done: false,
      summaryLine: `${repo}#${snapshot.number} @ ${state.watchedSha.slice(0, 8)}: ${checks.pending.length} pending, ${checks.passed.length} passed`,
    };
  }

  // Zero pending, zero failed, zero findings.
  if (options.timeoutSeconds === 0) {
    return {
      done: true,
      report: buildReport("all_clear", EXIT_ALL_CLEAR, []),
      summaryLine: `${repo}#${snapshot.number}: all clear (${checks.passed.length} passed)`,
    };
  }

  if (options.settleSeconds === 0 && checks.total > 0) {
    return {
      done: true,
      report: buildReport("all_clear", EXIT_ALL_CLEAR, []),
      summaryLine: `${repo}#${snapshot.number}: all clear (${checks.passed.length} passed)`,
    };
  }

  if (state.settledSinceMs === null) {
    state.settledSinceMs = nowMs;
  }
  const settledMs = nowMs - state.settledSinceMs;
  const settleTargetMs = options.settleSeconds * 1000;
  if (settledMs >= settleTargetMs) {
    return {
      done: true,
      report: buildReport("all_clear", EXIT_ALL_CLEAR, []),
      summaryLine: `${repo}#${snapshot.number}: all clear (${checks.passed.length} passed)`,
    };
  }

  if (nowMs - startedAtMs >= options.timeoutSeconds * 1000) {
    return {
      done: true,
      report: buildReport("timeout", EXIT_TIMEOUT, [], "Timed out during post-check settle window"),
      summaryLine: `${repo}#${snapshot.number}: timed out while settling`,
    };
  }

  const remainingSettle = Math.ceil((settleTargetMs - settledMs) / 1000);
  const checkNote = checks.total === 0 ? "0 checks reported yet" : `${checks.passed.length} passed`;
  return {
    done: false,
    summaryLine: `${repo}#${snapshot.number} @ ${state.watchedSha.slice(0, 8)}: ${checkNote}, settling (${remainingSettle}s left)`,
  };
}

function summarizeBody(body: string, maxChars = 600): string {
  const cleaned = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}... (truncated, ${cleaned.length} chars total)`;
}

export function formatTextReport(report: WatchReport): string {
  const lines: string[] = [];
  lines.push(
    `EVENT: ${report.event} (${report.repo}#${report.number} @ ${report.headSha.slice(0, 10)}, ${report.elapsedSeconds}s)`,
  );
  lines.push(`URL: ${report.url}`);
  lines.push(
    `CHECKS: ${report.checks.passed} passed, ${report.checks.pending} pending, ${report.checks.failed.length} failed (${report.checks.total} total)`,
  );
  if (report.reason) {
    lines.push(`REASON: ${report.reason}`);
  }

  if (report.checks.failed.length > 0 && report.event !== "pr_state_changed") {
    lines.push("");
    lines.push("FAILED CHECKS:");
    for (const check of report.checks.failed) {
      const outcome = check.conclusion ?? check.status;
      lines.push(`- ${check.name} [${outcome}]${check.url ? ` ${check.url}` : ""}`);
      if (check.logPath) {
        lines.push(`  log: ${check.logPath} (${check.logLines ?? 0} lines)`);
      }
      if (check.logTail) {
        lines.push("  tail:");
        for (const tailLine of check.logTail.split("\n")) {
          lines.push(`    ${tailLine}`);
        }
      }
    }
  }

  if (report.findings.length > 0) {
    lines.push("");
    lines.push(`FINDINGS (${report.findings.length}):`);
    for (const finding of report.findings) {
      if (finding.kind === "review_thread") {
        const range =
          finding.startLine && finding.line && finding.startLine !== finding.line
            ? `${finding.startLine}-${finding.line}`
            : finding.line
              ? `${finding.line}`
              : "";
        const loc = finding.path ? `${finding.path}${range ? `:${range}` : ""}` : "(no path)";
        lines.push(
          `- [thread ${finding.id}] ${loc} by @${finding.author}${finding.url ? ` (${finding.url})` : ""}`,
        );
      } else if (finding.kind === "review") {
        lines.push(
          `- [review ${finding.id} ${finding.reviewState ?? ""}] by @${finding.author}${finding.url ? ` (${finding.url})` : ""}`,
        );
      } else {
        lines.push(
          `- [comment ${finding.id}] by @${finding.author}${finding.url ? ` (${finding.url})` : ""}`,
        );
      }
      const snippet = summarizeBody(finding.body);
      if (snippet) {
        for (const bodyLine of snippet.split("\n")) {
          lines.push(`  ${bodyLine}`);
        }
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

async function execGh(args: string[], timeoutMs = 30_000): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`gh ${args.slice(0, 3).join(" ")} timed out after ${timeoutMs}ms`));
        return;
      }
      const status = code ?? (signal ? 128 : 1);
      resolve({ status, stdout, stderr });
    });
  });
}

async function resolveTarget(options: CliOptions): Promise<PrTarget> {
  if (options.pr) {
    const fromUrl = parsePrUrl(options.pr);
    if (fromUrl) return fromUrl;
    const numeric = /^#?(\d+)$/.exec(options.pr.trim());
    if (numeric && options.repo) {
      const { owner, name } = parseRepoSlug(options.repo);
      return { owner, name, number: Number.parseInt(numeric[1], 10) };
    }
  }

  const viewArgs = ["pr", "view"];
  if (options.pr) viewArgs.push(options.pr);
  if (options.repo) viewArgs.push("-R", options.repo);
  viewArgs.push("--json", "number,url");

  const result = await execGh(viewArgs);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `gh pr view failed with exit ${result.status}`);
  }
  const parsed = JSON.parse(result.stdout) as { number?: number; url?: string };
  if (parsed.url) {
    const fromUrl = parsePrUrl(parsed.url);
    if (fromUrl) return fromUrl;
  }
  throw new Error(`could not resolve PR target from gh pr view output: ${result.stdout.trim()}`);
}

interface GraphqlPageInfo {
  hasNextPage?: boolean;
  endCursor?: string | null;
}

interface GraphqlPullRequestData {
  number: number;
  url: string;
  state: string;
  isDraft?: boolean;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  commits?: {
    nodes?: Array<{
      commit?: {
        oid?: string;
        statusCheckRollup?: {
          contexts?: {
            pageInfo?: GraphqlPageInfo;
            nodes?: RawCheckNode[];
          } | null;
        } | null;
      } | null;
    }>;
  } | null;
  reviewThreads?: {
    pageInfo?: GraphqlPageInfo;
    nodes?: RawReviewThread[];
  } | null;
  reviews?: {
    nodes?: RawReview[];
  } | null;
  comments?: {
    nodes?: RawIssueComment[];
  } | null;
}

interface GraphqlResponseData {
  viewer?: { login?: string | null } | null;
  repository?: { pullRequest?: GraphqlPullRequestData | null } | null;
}

interface GraphqlEnvelope {
  data?: GraphqlResponseData;
  errors?: Array<{ message?: string }>;
}

async function runGraphql(query: string, vars: Record<string, string | number>): Promise<GraphqlResponseData | undefined> {
  const args = ["api", "graphql"];
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value === "number") {
      args.push("-F", `${key}=${value}`);
    } else {
      args.push("-f", `${key}=${value}`);
    }
  }
  args.push("-f", `query=${query}`);

  const result = await execGh(args);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `gh api graphql failed with exit ${result.status}`);
  }
  const payload = JSON.parse(result.stdout) as GraphqlEnvelope;
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    const messages = payload.errors.map((e) => e.message ?? JSON.stringify(e)).join("; ");
    throw new Error(`GraphQL error: ${messages}`);
  }
  return payload.data;
}

async function fetchSnapshot(target: PrTarget): Promise<PrSnapshot> {
  const data = await runGraphql(PRIMARY_QUERY, {
    owner: target.owner,
    name: target.name,
    number: target.number,
  });
  const pr = data?.repository?.pullRequest;
  if (!pr) {
    throw new Error(`pull request ${target.owner}/${target.name}#${target.number} not found`);
  }

  const commitNode = pr.commits?.nodes?.[0]?.commit;
  const rollup = commitNode?.statusCheckRollup;
  const checks: RawCheckNode[] = [...(rollup?.contexts?.nodes ?? [])];
  let contextsCursor: string | null = rollup?.contexts?.pageInfo?.hasNextPage
    ? rollup.contexts.pageInfo.endCursor ?? null
    : null;

  while (contextsCursor) {
    const page = await runGraphql(CONTEXTS_PAGE_QUERY, {
      owner: target.owner,
      name: target.name,
      number: target.number,
      after: contextsCursor,
    });
    const nextContexts = page?.repository?.pullRequest?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
    checks.push(...(nextContexts?.nodes ?? []));
    contextsCursor = nextContexts?.pageInfo?.hasNextPage ? nextContexts.pageInfo.endCursor ?? null : null;
  }

  const reviewThreads: RawReviewThread[] = [...(pr.reviewThreads?.nodes ?? [])];
  let threadsCursor: string | null = pr.reviewThreads?.pageInfo?.hasNextPage
    ? pr.reviewThreads.pageInfo.endCursor ?? null
    : null;

  while (threadsCursor) {
    const page = await runGraphql(THREADS_PAGE_QUERY, {
      owner: target.owner,
      name: target.name,
      number: target.number,
      after: threadsCursor,
    });
    const nextThreads = page?.repository?.pullRequest?.reviewThreads;
    reviewThreads.push(...(nextThreads?.nodes ?? []));
    threadsCursor = nextThreads?.pageInfo?.hasNextPage ? nextThreads.pageInfo.endCursor ?? null : null;
  }

  return {
    viewerLogin: data?.viewer?.login ?? "",
    owner: target.owner,
    name: target.name,
    number: pr.number,
    url: pr.url,
    state: pr.state,
    isDraft: Boolean(pr.isDraft),
    headRefName: pr.headRefName ?? "",
    headRefOid: pr.headRefOid ?? commitNode?.oid ?? "",
    baseRefName: pr.baseRefName ?? "",
    checks,
    reviewThreads,
    reviews: pr.reviews?.nodes ?? [],
    comments: pr.comments?.nodes ?? [],
  };
}

async function attachFailedLogs(report: WatchReport, logDir: string): Promise<void> {
  if (report.checks.failed.length === 0) return;
  try {
    mkdirSync(logDir, { recursive: true });
  } catch {
    return;
  }

  const seen = new Set<string>();
  let fetched = 0;
  for (const check of report.checks.failed) {
    if (fetched >= 5) break;
    const info = extractActionsRunInfo(check.url);
    if (!info) continue;
    const key = `${info.runId}:${info.jobId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fetched++;

    const args = ["run", "view", info.runId, "-R", report.repo];
    if (info.jobId) args.push("--job", info.jobId);
    args.push("--log-failed");
    try {
      const result = await execGh(args, 30_000);
      if (result.status !== 0 || result.stdout.trim().length === 0) continue;
      const cleaned = stripAnsiAndCr(result.stdout);
      const fileName = info.jobId
        ? `pr-${report.number}-run-${info.runId}-job-${info.jobId}.log`
        : `pr-${report.number}-run-${info.runId}.log`;
      const logPath = join(logDir, fileName);
      writeFileSync(logPath, cleaned, "utf8");
      const allLines = cleaned.replace(/\n$/, "").split("\n");
      check.logPath = logPath;
      check.logLines = allLines.length;
      check.logTail = allLines.slice(-15).join("\n");
    } catch {
      // Nonessential log fetch failures must never fail the watch report.
    }
  }
}

class ProgressReporter {
  private lastLine = "";
  private readonly tty = Boolean(process.stderr.isTTY);

  update(message: string): void {
    const line = `gh-pr-watch: ${message}`;
    if (this.tty) {
      process.stderr.write(`\r\x1b[2K${line}`);
      this.lastLine = line;
    } else if (line !== this.lastLine) {
      process.stderr.write(`${line}\n`);
      this.lastLine = line;
    }
  }

  clear(): void {
    if (this.tty && this.lastLine) {
      process.stderr.write("\r\x1b[2K");
      this.lastLine = "";
    }
  }
}

async function sleepCancellable(ms: number, signal: { aborted: boolean; onAbort?: () => void }): Promise<void> {
  if (ms <= 0 || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.onAbort = undefined;
      resolve();
    }, ms);
    signal.onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.version) {
    process.stdout.write(`gh-pr-watch ${VERSION}\n`);
    return;
  }
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const progress = new ProgressReporter();
  const abort = { aborted: false, onAbort: undefined as (() => void) | undefined };
  let interruptExitCode = 130;
  const onSigint = () => {
    interruptExitCode = 130;
    abort.aborted = true;
    abort.onAbort?.();
  };
  const onSigterm = () => {
    interruptExitCode = 143;
    abort.aborted = true;
    abort.onAbort?.();
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  try {
    const target = await resolveTarget(options);
    const startedAtMs = Date.now();
    const initial = await fetchSnapshot(target);
    const baseline = captureBaseline(initial);
    const state: EvaluationState = {
      watchedSha: options.sha ?? initial.headRefOid,
      settledSinceMs: null,
    };

    let current = initial;
    let consecutiveErrors = 0;

    while (!abort.aborted) {
      const nowMs = Date.now();
      const outcome = evaluateSnapshot(current, baseline, state, nowMs, startedAtMs, options);
      if (outcome.done && outcome.report) {
        const shouldFetchLogs =
          outcome.report.event === "check_failed" ||
          outcome.report.event === "check_failed_and_finding";
        if (options.saveFailedLogs && options.logDir && shouldFetchLogs) {
          progress.update(`fetching failed logs for ${outcome.report.checks.failed.length} check(s)`);
          await attachFailedLogs(outcome.report, options.logDir);
        }
        progress.clear();
        if (options.json) {
          process.stdout.write(`${JSON.stringify(outcome.report, null, 2)}\n`);
        } else {
          process.stdout.write(formatTextReport(outcome.report));
        }
        process.exitCode = outcome.report.exitCode;
        return;
      }

      progress.update(outcome.summaryLine);

      const intervalMs = options.intervalSeconds * 1000;
      const remainingTimeoutMs = Math.max(0, options.timeoutSeconds * 1000 - (Date.now() - startedAtMs));
      let sleepMs = Math.min(intervalMs, remainingTimeoutMs);
      if (state.settledSinceMs !== null) {
        const remainingSettleMs = Math.max(0, options.settleSeconds * 1000 - (Date.now() - state.settledSinceMs));
        sleepMs = Math.min(sleepMs, remainingSettleMs);
      }
      await sleepCancellable(Math.max(250, sleepMs), abort);
      if (abort.aborted) break;

      try {
        current = await fetchSnapshot(target);
        consecutiveErrors = 0;
      } catch (err) {
        consecutiveErrors++;
        const msg = err instanceof Error ? err.message : String(err);
        if (consecutiveErrors >= 3) {
          throw new Error(`3 consecutive GitHub API failures (last: ${msg})`);
        }
        progress.update(`transient API error (${consecutiveErrors}/3): ${msg}`);
      }
    }

    progress.clear();
    process.exitCode = interruptExitCode;
  } finally {
    progress.clear();
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }
}

if (import.meta.main) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`gh-pr-watch: ${message}\n`);
    process.exitCode = EXIT_ERROR;
  });
}
