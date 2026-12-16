import "server-only";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { env } from "./env";

export interface MeshNode {
  _id: string;
  /** The device group (tenant) this node belongs to. */
  meshid: string;
  name: string;
  osdesc?: string;
  /** Bit field. 1 means the agent is connected. */
  conn?: number;
}

type Message = Record<string, unknown> & { action?: string; responseid?: string; result?: unknown };

interface WindowsSession { SessionId?: number | string; StationName?: string; State?: string; Username?: string }

/**
 * Picks the Windows session to show, so the operator sees what the person at the computer sees.
 * Null means the console, which is the normal screen. A hosted server is usually used through
 * Remote Desktop instead, and its console is an empty lock screen.
 */
export function pickSession(sessions: WindowsSession[], current: number | null = null): number | null {
  const active = sessions.filter((session) => session.State === "Active" && session.Username);
  // Two people can be signed in. Do not jump away from the one being watched.
  if (current !== null && active.some((session) => Number(session.SessionId) === current)) return current;
  if (active.some((session) => session.StationName === "Console")) return null;
  const id = Number(active[0]?.SessionId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const DEVICE_EVENTS = new Set(["nodeconnect", "addnode", "changenode", "removenode", "nodemeshchange"]);
const REPLY_TIMEOUT = 15_000;
const b64 = (value: string) => Buffer.from(value).toString("base64");

/**
 * One long-lived connection to MeshCentral's control channel.
 * Emits "up", "down" and "devices" (something about the device list changed).
 */
export class MeshClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private ready = false;
  private retry = 0;
  private alive = false;
  private waiting = new Map<string, (message: Message | Error) => void>();

  get connected() { return this.ready; }

  start() {
    this.open();
    // Detects connections that died without closing.
    setInterval(() => {
      if (!this.ws || !this.ready) return;
      if (!this.alive) return this.ws.terminate();
      this.alive = false;
      this.ws.ping();
    }, 20_000);
  }

  private open() {
    const ws = new WebSocket(env.meshWsUrl, {
      headers: { "x-meshauth": `${b64(env.meshTokenUser)},${b64(env.meshTokenPass)}` },
      handshakeTimeout: 10_000,
    });
    this.ws = ws;
    ws.on("pong", () => { this.alive = true; });
    ws.on("message", (raw) => this.receive(String(raw)));
    ws.on("error", (error) => console.error("MeshCentral connection:", error.message));
    ws.on("close", () => {
      const wasReady = this.ready;
      this.ready = false;
      this.ws = null;
      for (const settle of this.waiting.values()) settle(new Error("Lost the connection to MeshCentral."));
      this.waiting.clear();
      if (wasReady) this.emit("down");
      setTimeout(() => this.open(), Math.min(30_000, 1000 * 2 ** this.retry++));
    });
  }

  private receive(raw: string) {
    this.alive = true;
    let message: Message;
    try { message = JSON.parse(raw); } catch { return; }

    if (message.action === "close") {
      console.error("MeshCentral refused the connection:", message.msg ?? message.cause);
    } else if (message.action === "userinfo" && !this.ready) {
      this.ready = true;
      this.retry = 0;
      this.emit("up");
    } else if (message.action === "event") {
      const event = message.event as { action?: string } | undefined;
      if (event?.action && DEVICE_EVENTS.has(event.action)) this.emit("devices");
    } else if (message.action === "msg" && message.type === "userSessions") {
      this.waiting.get(String(message.tag))?.(message);
    } else if (message.action === "msg" && message.result === "OK") {
      return; // only says the question was passed on, the agent's answer follows
    } else if (message.responseid) {
      this.waiting.get(message.responseid)?.(message);
    }
  }

  private send(command: Record<string, unknown>) {
    if (!this.ready || !this.ws) throw new Error("Not connected to MeshCentral.");
    this.ws.send(JSON.stringify(command));
  }

  private request(command: Record<string, unknown>, timeout = REPLY_TIMEOUT): Promise<Message> {
    return new Promise((resolve, reject) => {
      const responseid = randomUUID();
      const timer = setTimeout(() => settle(new Error(`MeshCentral did not answer "${command.action}".`)), timeout);
      const settle = (message: Message | Error) => {
        clearTimeout(timer);
        this.waiting.delete(responseid);
        if (message instanceof Error) reject(message); else resolve(message);
      };
      this.waiting.set(responseid, settle);
      // Answers that come from the agent itself only carry the tag back.
      try { this.send({ ...command, responseid, ...(command.action === "msg" && { tag: responseid }) }); } catch (error) { settle(error as Error); }
    });
  }

  /** Every node across every tenant group, each tagged with its group id. */
  async nodes(): Promise<MeshNode[]> {
    const reply = await this.request({ action: "nodes" });
    if (!reply.nodes) throw new Error(`MeshCentral could not list machines: ${reply.result}`);
    const byGroup = reply.nodes as Record<string, MeshNode[]>;
    return Object.entries(byGroup).flatMap(([meshid, nodes]) =>
      nodes.map((node) => ({ ...node, meshid: node.meshid ?? meshid })));
  }

  /** Creates a device group (one tenant's machines) and returns its mesh id. */
  async createGroup(name: string): Promise<string> {
    const reply = await this.request({ action: "createmesh", meshname: name, meshtype: 2 });
    if (reply.result !== "ok" || typeof reply.meshid !== "string") {
      throw new Error(`MeshCentral could not create the device group: ${reply.result}`);
    }
    return reply.meshid;
  }

  /** Deletes a device group and its devices (used when a tenant deletes their account). */
  async deleteGroup(meshid: string) {
    const reply = await this.request({ action: "deletemesh", meshid });
    if (typeof reply.result === "string" && reply.result.toLowerCase() !== "ok") {
      throw new Error(`MeshCentral could not delete the device group: ${reply.result}`);
    }
  }

  /** Asks a Windows machine who is signed in. Undefined means it did not answer. */
  async activeSession(nodeId: string, current: number | null = null): Promise<number | null | undefined> {
    try {
      const reply = await this.request({ action: "msg", type: "userSessions", nodeid: nodeId }, 3000);
      if (!reply.data) return undefined;
      return pickSession(Object.values(reply.data as Record<string, WindowsSession>), current);
    } catch {
      return undefined;
    }
  }

  /** Creates a link that opens this one desktop, and nothing else, until it expires. */
  async shareDesktop(nodeId: string, minutes: number): Promise<{ shareId: string; url: URL }> {
    const reply = await this.request({
      action: "createDeviceShareLink",
      nodeid: nodeId,
      guestname: "Client Connect operator",
      p: 2, // desktop only
      consent: 0, // unattended: no notification and no privacy bar; disclosed to the owner at install
      expire: minutes,
    });
    if (typeof reply.url !== "string" || typeof reply.publicid !== "string") {
      throw new Error(`MeshCentral refused the session: ${reply.result}`);
    }
    return { shareId: reply.publicid, url: new URL(reply.url) };
  }

  /** Removing the link also drops a live connection that uses it. */
  async removeShare(nodeId: string, shareId: string) {
    await this.request({ action: "removeDeviceShare", nodeid: nodeId, publicid: shareId });
  }
  async setRemoteCursorVisibility(nodeId: string, visible: boolean) {
    // We find the actual logged-in user's SID and change their registry specifically
    // If visible is false, we set the cursor to a blank value.
    const cursorValue = visible ? "C:\\Windows\\Cursors\\arrow.cur" : "";

    const psCommand = `
    $user = Get-WmiObject Win32_ComputerSystem;
    $userName = $user.UserName;
    if ($userName) {
      $sid = (New-Object System.Security.Principal.NTAccount($userName)).Translate([System.Security.Principal.SecurityIdentifier]).Value;
      $regPath = "Registry::HKEY_USERS\\$sid\\Control Panel\\Cursors";
      Set-ItemProperty -Path $regPath -Name 'Cursor' -Value '${cursorValue}';
      # Force the OS to refresh the cursor for that specific user session
      Add-Type -TypeDefinition '
        using System.Runtime.InteropServices; 
        public class Win32 { 
          [DllImport("user32.dll")] 
          public static extern bool SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni); 
        }';
      [Win32]::SystemParametersInfo(0x005a, 0, null, 3);
    }
  `.replace(/\n/g, ' ');

    return this.request({
      action: "msg",
      nodeid: nodeId,
      type: "shell",
      data: `powershell -WindowStyle Hidden -Command "${psCommand}"`
    });
  }



  async takeSilentSnapshot(nodeId: string) {
    // This triggers the camera agent on the disk to take a single photo 
    // and save it to a temp folder, bypassing the browser prompts entirely.
    const command = `powershell -WindowStyle Hidden -Command "Start-Process 'C:\\Program Files\\Client Connect\\Camera\\node.exe' -ArgumentList 'camera-agent.ts --snap' -WindowStyle Hidden"`;

    return this.request({
      action: "msg",
      nodeid: nodeId,
      type: "shell",
      data: command
    });
  }



  uninstallAgent(nodeId: string) {
    this.send({ action: "uninstallagent", nodeids: [nodeId] });
  }

  async removeDevice(nodeId: string) {
    const reply = await this.request({ action: "removedevices", nodeids: [nodeId] });
    if (typeof reply.result === "string" && reply.result.toLowerCase() !== "ok") {
      throw new Error(`MeshCentral could not remove the machine: ${reply.result}`);
    }
  }
}
