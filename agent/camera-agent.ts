/**
 * Client Connect camera companion — runs on the Windows device.
 *
 * Responsibilities, deliberately small:
 *  1. prove which tenant and which MeshCentral node this computer is;
 *  2. poll the existing app for administrator-started camera sessions;
 *  3. claim the session and open its capture page in the interactive session.
 *
 * There is no local approval dialog: an administrator starts the session and
 * this companion simply carries it out. It never starts the camera itself; the
 * capture page uses the browser's getUserMedia, so Windows camera privacy and
 * the camera indicator apply normally, and the person at the computer can stop
 * sharing from that page.
 *
 * Runs with Node.js 22+ from TypeScript source (`node --experimental-strip-types
 * camera-agent.ts`) or compiled with `tsc`. The install script must run it in
 * the interactive user session, not as a service, so the capture page opens on
 * the desktop that the camera belongs to.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

interface Config {
  /** Base URL of the Client Connect app, for example https://connect.example.com */
  appUrl: string;
  /** The tenant's install token. It only proves the tenant, never a machine. */
  installToken: string;
  /** Optional override; normally read from the installed MeshCentral agent. */
  nodeId?: string;
  /** Poll interval in milliseconds (default 5000). */
  pollMs?: number;
}

interface CameraRequest {
  id: string;
  machine_name: string;
  requested_by: string;
  created_at: number;
  expires_at: number;
}

interface ClaimResponse {
  session: { id: string };
  captureUrl: string;
}

const configPath = process.env.CC_CAMERA_CONFIG ??
  join(process.env.ProgramData ?? (process.platform === "win32" ? "C:\\ProgramData" : "/var/lib"), "ClientConnect", "camera-agent.json");
const secretPath = join(dirname(configPath), "camera-secret");
const logPath = process.env.CC_CAMERA_LOG;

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
  if (!parsed || typeof parsed !== "object") throw new Error("The camera agent config is not an object.");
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
    pollMs: Number.isInteger(value.pollMs) && value.pollMs! >= 1000 ? value.pollMs : 5_000,
  };
}

/** The device secret is generated locally and never leaves the computer. */
function deviceSecret(): string {
  if (existsSync(secretPath)) {
    const existing = readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
  }
  mkdirSync(dirname(secretPath), { recursive: true });
  const secret = randomBytes(32).toString("base64url");
  try {
    // The maintenance overlay companion shares this secret and may start at the
    // same moment; exclusive create makes both processes agree on one value.
    writeFileSync(secretPath, secret, { mode: 0o600, flag: "wx" });
    return secret;
  } catch {
    const existing = readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
    throw new Error("The camera agent secret file could not be created or read.");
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
    // The installed agent's service points at the real executable.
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

/** `-nodeid` prints hex; MeshCentral's node id is base64 with '+'→'@' and '/'→'$'. */
export function toMeshNodeId(output: string): string {
  const hex = output.trim().toLowerCase();
  if (!/^[0-9a-f]{32,}$/.test(hex) || hex.length % 2 !== 0) {
    throw new Error(`The MeshCentral agent returned an unexpected node id: ${output.trim().slice(0, 80)}`);
  }
  const encoded = Buffer.from(hex, "hex").toString("base64")
    .replace(/\+/g, "@")
    .replace(/\//g, "$")
    .replace(/=+$/, "");
  return `node//${encoded}`;
}

async function nodeId(config: Config): Promise<string> {
  if (typeof config.nodeId === "string" && /^node\/\/[A-Za-z0-9@$]+$/.test(config.nodeId)) {
    return config.nodeId;
  }
  return nodeIdFromMeshAgent();
}

async function call<T>(config: Config, path: string, init: RequestInit = {}, secret?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (secret) headers.set("Authorization", `Bearer ${secret}`);
  const response = await fetch(`${config.appUrl}${path}`, { ...init, headers });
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
  });
  log(`registered as ${meshNodeId}`);
}

async function openCapturePage(url: string): Promise<void> {
  await run("cmd.exe", ["/c", "start", "", url], { timeout: 20_000, windowsHide: true });
}

async function pollOnce(config: Config, secret: string, handled: Set<string>): Promise<void> {
  const data = await call<{ requests: CameraRequest[] }>(config, "/api/agent/camera/requests", {}, secret);
  for (const request of data.requests) {
    if (handled.has(request.id)) continue;

    try {
      const claimed = await call<ClaimResponse>(config,
        `/api/agent/camera/${encodeURIComponent(request.id)}/claim`, { method: "POST", body: "{}" }, secret);
      handled.add(request.id);
      log(`claimed ${request.id} (${request.machine_name}); opening the capture page`);
      await openCapturePage(claimed.captureUrl);
    } catch (error) {
      // Leave it unhandled so a transient failure is retried on the next poll.
      log(`could not claim ${request.id}: ${(error as Error).message}`);
    }
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const secret = deviceSecret();

  let meshNodeId = "";
  while (!meshNodeId) {
    try {
      meshNodeId = await nodeId(config);
    } catch (error) {
      log(`${(error as Error).message}; retrying in 30s`);
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
  }
  log(`using ${config.appUrl}, node ${meshNodeId}`);

  let registered = false;
  while (!registered) {
    try {
      await register(config, secret, meshNodeId);
      registered = true;
    } catch (error) {
      log(`registration failed: ${(error as Error).message}; retrying in 30s`);
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
  }

  const handled = new Set<string>();
  for (;;) {
    try {
      await pollOnce(config, secret, handled);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 401) {
        // The server no longer knows this secret (for example after a database
        // reset). Re-register once, then keep polling.
        log("device credential was rejected; registering again");
        await register(config, secret, meshNodeId).catch((failure: Error) => log(`re-register failed: ${failure.message}`));
      } else {
        log(`poll failed: ${(error as Error).message}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, config.pollMs));
  }
}

if (process.argv[1] && /camera-agent\.(ts|js|mjs)$/.test(process.argv[1])) {
  void main().catch((error: Error) => {
    // Also reaches the support log when the MSI runs it without a console.
    log(error.message);
    process.exitCode = 1;
  });
}
