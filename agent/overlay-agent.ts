/**
 * Client Connect remote-maintenance overlay companion — runs on the Windows device.
 *
 * It reuses the camera companion's device identity and polls the app for an
 * active authorized remote support session. While one is active it starts a
 * local full-screen overlay in the signed-in user's session and keeps a lease
 * file fresh. The overlay window excludes itself from screen capture with
 * SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE), so the remote operator
 * still sees and controls the real desktop.
 *
 * Safety:
 *  - code only shows the overlay while the server confirms an active,
 *    unexpired session for this approved machine;
 *  - the server heartbeat is confirmed only after overlay-window.ps1 reports
 *    (via the ready file) that display-affinity succeeded, its capture probe
 *    passed, and the notice is actually on screen;
 *  - if the server cannot be reached for a short grace period, or the agent
 *    exits/crashes, the overlay hides and confirmation stops; the server then
 *    ends the session and removes the MeshCentral share;
 *  - clicking End in the overlay writes an end-request file which this agent
 *    sends to POST /api/agent/overlay/end; the server ends the remote session.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { toMeshNodeId } from "./camera-agent.ts";

const run = promisify(execFile);

interface Config {
  /** Base URL of the Client Connect app, for example https://connect.example.com */
  appUrl: string;
  /** The tenant's install token. It only proves the tenant, never a machine. */
  installToken: string;
  /** Optional override; normally read from the installed MeshCentral agent. */
  nodeId?: string;
}

interface OverlayState {
  active?: unknown;
}

/** How long a previously confirmed active session may go unconfirmed before the overlay hides. */
export const CONFIRM_GRACE_MS = 10_000;

/** True when the server has not confirmed an active session within the grace period. */
export function confirmationExpired(lastConfirmedAt: number, now: number, graceMs = CONFIRM_GRACE_MS): boolean {
  return lastConfirmedAt > 0 && now - lastConfirmedAt > graceMs;
}

/** How old the window's "notice is really visible" timestamp may be. */
export const OVERLAY_READY_MAX_AGE_MS = 4_000;

/** Restart backoff after an unexpected overlay-window exit; recovers well inside the server's 30s heartbeat timeout. */
export const OVERLAY_RESTART_BASE_MS = 1_500;
export const OVERLAY_RESTART_MAX_MS = 10_000;

export function overlayRestartDelayMs(consecutiveFailures: number): number {
  const raw = Number.isFinite(consecutiveFailures) ? Math.floor(consecutiveFailures) : 10;
  const failures = Math.max(1, Math.min(10, raw));
  return Math.min(OVERLAY_RESTART_MAX_MS, OVERLAY_RESTART_BASE_MS * Math.pow(2, failures - 1));
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const configPath = process.env.CC_OVERLAY_CONFIG ?? process.env.CC_CAMERA_CONFIG ??
  join(process.env.ProgramData ?? (process.platform === "win32" ? "C:\\ProgramData" : "/var/lib"), "ClientConnect", "camera-agent.json");
const secretPath = join(dirname(configPath), "camera-secret");
const leasePath = process.env.CC_OVERLAY_LEASE ?? join(dirname(configPath), "overlay-lease");
const endRequestPath = process.env.CC_OVERLAY_END_REQUEST ?? join(dirname(configPath), "overlay-end-request");
const readyPath = process.env.CC_OVERLAY_READY ?? join(dirname(configPath), "overlay-ready");
const logPath = process.env.CC_OVERLAY_LOG;
const overlayWindowScript = join(scriptDir, "overlay-window.ps1");

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function log(message: string) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  if (!logPath) return;
  try {
    // Keep the support log from growing without bound across months of uptime.
    if (existsSync(logPath) && statSync(logPath).size > 1_000_000) writeFileSync(logPath, "");
    appendFileSync(logPath, `${line}\n`);
  } catch {
    // Logging must never stop the companion.
  }
}

function loadConfig(): Config {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new Error(`Cannot read ${configPath}. Create it with appUrl and installToken.`);
  }
  if (!parsed || typeof parsed !== "object") throw new Error("The overlay agent config is not an object.");
  const value = parsed as Partial<Config>;
  if (typeof value.appUrl !== "string" || !/^https?:\/\//.test(value.appUrl)) {
    throw new Error("config.appUrl must be the Client Connect URL, including https://.");
  }
  if (typeof value.installToken !== "string" || value.installToken.length < 8) {
    throw new Error("config.installToken is missing.");
  }
  return {
    appUrl: value.appUrl.replace(/\/+$/, ""),
    installToken: value.installToken,
    nodeId: typeof value.nodeId === "string" ? value.nodeId : undefined,
  };
}

/** Shares camera-secret with the camera companion; both may start at the same time. */
function deviceSecret(): string {
  if (existsSync(secretPath)) {
    const existing = readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
  }
  mkdirSync(dirname(secretPath), { recursive: true });
  const secret = randomBytes(32).toString("base64url");
  try {
    writeFileSync(secretPath, secret, { mode: 0o600, flag: "wx" });
    return secret;
  } catch {
    const existing = readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
    throw new Error("The device secret file could not be created or read.");
  }
}

async function nodeIdFromMeshAgent(): Promise<string> {
  const candidates = [
    "C:\\Program Files\\Mesh Agent\\ClientConnect.exe",
    "C:\\Program Files\\Mesh Agent\\MeshAgent.exe",
    "C:\\Program Files (x86)\\Mesh Agent\\MeshAgent.exe",
  ];
  let executable = candidates.find((path) => existsSync(path));

  if (!executable && process.platform === "win32") {
    for (const service of ["clientconnectagent", "MeshAgent"]) {
      try {
        const { stdout } = await run("reg.exe", [
          "query", `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${service}`, "/v", "ImagePath",
        ], { windowsHide: true });
        const match = /REG_(?:EXPAND_)?SZ\s+"?([^"\r\n]+)"?/i.exec(stdout);
        if (match) {
          executable = match[1].trim();
          break;
        }
      } catch {
        // try the next service name
      }
    }
  }

  if (!executable) throw new Error("Cannot find the installed MeshCentral agent. Set config.nodeId instead.");
  const { stdout } = await run(executable, ["-nodeid"], { timeout: 20_000, windowsHide: true });
  return toMeshNodeId(stdout);
}

async function nodeId(config: Config): Promise<string> {
  if (typeof config.nodeId === "string" && /^node\/\/[A-Za-z0-9@$]+$/.test(config.nodeId)) {
    return config.nodeId;
  }
  return nodeIdFromMeshAgent();
}

async function call<T>(config: Config, path: string, init: RequestInit, secret: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  headers.set("Authorization", `Bearer ${secret}`);
  const response = await fetch(`${config.appUrl}${path}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(8_000),
  });
  const data: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string"
      ? data.error
      : `HTTP ${response.status}`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return data as T;
}

async function register(config: Config, secret: string, meshNodeId: string): Promise<void> {
  await call(config, "/api/agent/register", {
    method: "POST",
    body: JSON.stringify({
      installToken: config.installToken,
      nodeId: meshNodeId,
      secret,
    }),
  }, secret);
}

function writeLease(): void {
  try {
    mkdirSync(dirname(leasePath), { recursive: true });
    writeFileSync(leasePath, String(Date.now()), "utf8");
  } catch (error) {
    log(`could not refresh overlay lease: ${(error as Error).message}`);
  }
}

function clearLease(): void {
  try { rmSync(leasePath, { force: true }); } catch { /* best effort */ }
}

function clearReady(): void {
  try { rmSync(readyPath, { force: true }); } catch { /* best effort */ }
}

export function readyTimestampFresh(stamp: number, now: number, maxAgeMs = OVERLAY_READY_MAX_AGE_MS): boolean {
  return Number.isFinite(stamp) && stamp > 0 && stamp <= now + 1_000 && now - stamp <= maxAgeMs;
}

/** True only while the window process has kept the verified-visible marker fresh. */
export function overlayReady(now: number): boolean {
  try {
    return readyTimestampFresh(Number(readFileSync(readyPath, "utf8").trim()), now);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  if (process.platform !== "win32") {
    log("The remote-maintenance overlay companion only runs on Windows.");
    process.exitCode = 1;
    return;
  }

  const config = loadConfig();
  const secret = deviceSecret();

  let meshNodeId = "";
  while (!meshNodeId) {
    try {
      meshNodeId = await nodeId(config);
    } catch (error) {
      log(`${(error as Error).message}; retrying in 30s`);
      await delay(30_000);
    }
  }
  log(`using ${config.appUrl}, node ${meshNodeId}`);

  let registered = false;
  while (!registered) {
    try {
      await register(config, secret, meshNodeId);
      registered = true;
      log("registered");
    } catch (error) {
      log(`registration failed: ${(error as Error).message}; retrying in 30s`);
      await delay(30_000);
    }
  }

  // A new agent instance starts from a clean slate; an old request or lease
  // must not affect the next remote session.
  clearLease();
  clearReady();
  try { rmSync(endRequestPath, { force: true }); } catch { /* best effort */ }

  const rawPoll = Number(process.env.CC_OVERLAY_POLL_MS);
  const pollMs = Number.isFinite(rawPoll) && rawPoll >= 250 ? Math.min(rawPoll, 60_000) : 2_000;
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

  interface RunningOverlay { proc: ChildProcess; stopping: boolean; }
  let overlay: RunningOverlay | null = null;
  let nextSpawnAt = 0;
  let overlayFailures = 0;
  let lastActiveConfirmed = 0;
  let nextRegisterAt = 0;

  function captureOutput(stream: NodeJS.ReadableStream | null, label: string): void {
    if (!stream) return;
    stream.setEncoding("utf8");
    let pending = "";
    stream.on("data", (chunk: string) => {
      pending += chunk;
      let index = pending.indexOf("\n");
      while (index >= 0) {
        const line = pending.slice(0, index).trimEnd();
        pending = pending.slice(index + 1);
        if (line) log(`${label}: ${line}`);
        index = pending.indexOf("\n");
      }
      if (pending.length > 4_000) pending = pending.slice(-2_000);
    });
  }

  function spawnOverlay(): void {
    if (!existsSync(overlayWindowScript)) {
      log(`missing ${overlayWindowScript}; cannot show the maintenance overlay`);
      overlayFailures++;
      nextSpawnAt = Date.now() + 30_000;
      return;
    }
    clearReady();
    writeLease();
    const args = [
      "-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
      "-File", overlayWindowScript,
      "-ParentPid", String(process.pid),
      "-LeasePath", leasePath,
      "-EndRequestPath", endRequestPath,
      "-ReadyPath", readyPath,
      "-LogPath", join(dirname(leasePath), "overlay.log"),
    ];
    let proc: ChildProcess;
    try {
      proc = spawn(powershell, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      log(`could not start overlay window: ${(error as Error).message}`);
      overlayFailures++;
      nextSpawnAt = Date.now() + overlayRestartDelayMs(overlayFailures);
      return;
    }
    const running: RunningOverlay = { proc, stopping: false };
    overlay = running;
    log(`showing maintenance overlay (pid ${proc.pid ?? "?"})`);
    captureOutput(proc.stdout, "overlay stdout");
    captureOutput(proc.stderr, "overlay stderr");
    proc.on("error", (error) => {
      if (overlay === running) overlay = null;
      clearReady();
      overlayFailures++;
      log(`overlay process error: ${error.message}`);
      nextSpawnAt = Date.now() + overlayRestartDelayMs(overlayFailures);
    });
    proc.on("exit", (code, signal) => {
      if (overlay === running) overlay = null;
      if (running.stopping) return;
      clearReady();
      overlayFailures++;
      const delayMs = overlayRestartDelayMs(overlayFailures);
      log(`overlay window exited unexpectedly (code ${code ?? "?"}, signal ${signal ?? "none"}); restarting in ${delayMs}ms`);
      nextSpawnAt = Date.now() + delayMs;
    });
  }

  function stopOverlay(reason: string): void {
    clearLease();
    clearReady();
    overlayFailures = 0;
    nextSpawnAt = 0;
    if (!overlay) return;
    log(`hiding maintenance overlay (${reason})`);
    overlay.stopping = true;
    try { overlay.proc.kill(); } catch { /* already gone */ }
    overlay = null;
  }

  async function api<T>(path: string, init: RequestInit): Promise<T> {
    try {
      return await call<T>(config, path, init, secret);
    } catch (error) {
      if ((error as { status?: number }).status === 401) {
        const now = Date.now();
        if (now >= nextRegisterAt) {
          nextRegisterAt = now + 30_000;
          log("device credential was rejected; registering again");
          await register(config, secret, meshNodeId).catch((failure: Error) => log(`re-register failed: ${failure.message}`));
        }
      }
      throw error;
    }
  }

  const cleanup = () => {
    clearLease();
    clearReady();
    if (overlay) {
      overlay.stopping = true;
      try { overlay.proc.kill(); } catch { /* already gone */ }
      overlay = null;
    }
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => { cleanup(); process.exit(0); });
  process.on("SIGTERM", () => { cleanup(); process.exit(0); });

  for (;;) {
    // The local user's End button writes this file. Deliver it before checking
    // active state, and keep retrying if the server is briefly unreachable.
    if (existsSync(endRequestPath)) {
      try {
        const result = await api<{ ended: number }>("/api/agent/overlay/end", { method: "POST", body: "{}" });
        rmSync(endRequestPath, { force: true });
        log(`local user ended remote support (${result.ended} session(s))`);
      } catch (error) {
        log(`could not end remote support yet: ${(error as Error).message}`);
      }
    }

    try {
      const shown = overlay !== null && !overlay.stopping && overlayReady(Date.now());
      if (shown) overlayFailures = 0;
      const state = await api<OverlayState>(`/api/agent/overlay${shown ? "?shown=1" : ""}`, {});
      if (state.active === true) {
        lastActiveConfirmed = Date.now();
        writeLease();
        if (!overlay && Date.now() >= nextSpawnAt) spawnOverlay();
      } else {
        lastActiveConfirmed = 0;
        stopOverlay("no active remote support session");
        try { rmSync(endRequestPath, { force: true }); } catch { /* best effort */ }
      }
    } catch (error) {
      log(`poll failed: ${(error as Error).message}`);
      if (confirmationExpired(lastActiveConfirmed, Date.now())) {
        if (lastActiveConfirmed > 0) log("could not confirm an active remote session; hiding overlay and stopping confirmation");
        lastActiveConfirmed = 0;
        stopOverlay("server unreachable");
      }
    }

    await delay(pollMs);
  }
}

if (process.argv[1] && /overlay-agent\.(ts|js|mjs)$/.test(process.argv[1])) {
  void main().catch((error: Error) => {
    // Also reaches the support log when the MSI runs it without a console.
    log(error.message);
    process.exitCode = 1;
  });
}
