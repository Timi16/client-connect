"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, ShieldCheck } from "lucide-react";
import { displayName } from "@/components/machine-list";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import type { CameraIceServer, CameraSessionInfo, CameraSignal } from "@/lib/camera";
import type { Machine } from "@/lib/types";
import { waitForIce } from "@/lib/webrtc";

interface Props {
  machine: Machine | null;
  open: boolean;
  onOpenChange(open: boolean): void;
}

const POLL_MS = 1_000;

function statusText(session: CameraSessionInfo | null, live: boolean, error: string) {
  if (error) return error;
  if (!session) return "Starting the camera…";
  switch (session.status) {
    case "pending":
      return "Waiting for the device to open its camera…";
    case "active":
      if (live) return "Live. The person at the computer can stop sharing at any time.";
      if (!session.claimed) return "Waiting for the camera companion on the device to open the camera page…";
      if (!session.answer_ready) return "The camera page opened on the device. Waiting for the camera to start — a camera permission prompt may be waiting on that computer.";
      return "Connecting the video…";
    case "denied":
      return "The camera session was declined on the device.";
    case "ended":
      return "The camera session has ended.";
    case "expired":
      return "The camera session expired before the device connected.";
  }
}

function statusLamp(session: CameraSessionInfo | null, live: boolean) {
  if (!session) return "pending";
  if (session.status === "active") return live ? "online" : "unknown";
  if (session.status === "pending") return "pending";
  return "offline";
}

/**
 * Administrator-side camera viewer.
 *
 * Opening this dialog starts the session directly: the server marks it active,
 * the device companion opens the capture page, and this component begins
 * WebRTC negotiation. There is no approval step on the device.
 */
export function CameraView({ machine, open, onOpenChange }: Props) {
  const [attempt, setAttempt] = useState(0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        {machine && (
          <Viewer
            // Remounting clears all state when another machine is picked or the
            // administrator asks again; the old viewer's cleanup ends its session.
            key={`${machine.id}:${attempt}`}
            machine={machine}
            onClose={onOpenChange}
            onAskAgain={() => setAttempt((value) => value + 1)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface ViewerProps {
  machine: Machine;
  onClose(open: boolean): void;
  onAskAgain(): void;
}

function Viewer({ machine, onClose, onAskAgain }: ViewerProps) {
  const [session, setSession] = useState<CameraSessionInfo | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState("");

  const video = useRef<HTMLVideoElement>(null);
  const sessionRef = useRef<CameraSessionInfo | null>(null);
  const endedRef = useRef(false);

  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
  }, [stream]);

  const end = useCallback(async (keepalive = false) => {
    const current = sessionRef.current;
    sessionRef.current = null;
    if (!current || (current.status !== "pending" && current.status !== "active")) return;
    await api("DELETE", `/api/camera-sessions/${current.id}`, undefined, keepalive).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let signal: ReturnType<typeof setInterval> | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let offered = false;
    let answered = false;
    let gotTrack = false;
    endedRef.current = false;

    const clearConnectTimer = () => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
    };

    const stopTimers = () => {
      if (poll) clearInterval(poll);
      if (signal) clearInterval(signal);
      clearConnectTimer();
      poll = null;
      signal = null;
    };

    const closePeer = () => {
      if (signal) clearInterval(signal);
      signal = null;
      pc?.close();
      pc = null;
      if (!cancelled) setStream(null);
    };

    async function startViewer(id: string, servers: CameraIceServer[]) {
      if (cancelled || pc) return;
      try {
        const peer = new RTCPeerConnection({ iceServers: servers });
        pc = peer;
        peer.addTransceiver("video", { direction: "recvonly" });
        peer.ontrack = (event) => {
          if (cancelled) return;
          gotTrack = true;
          clearConnectTimer();
          setError("");
          const [remote] = event.streams;
          setStream(remote ?? new MediaStream([event.track]));
        };
        peer.onconnectionstatechange = () => {
          if (cancelled) return;
          if (peer.connectionState === "failed") {
            clearConnectTimer();
            setError("The video connection failed. The device and this computer probably cannot reach each other directly; set CAMERA_ICE_SERVERS to a TURN server.");
          } else if (peer.connectionState === "connected") {
            clearConnectTimer();
            setError("");
          }
        };

        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        await waitForIce(peer);
        if (cancelled) return;
        await api("POST", `/api/camera-sessions/${id}/offer`, {
          sdp: peer.localDescription?.sdp,
          ice: [],
        });
        offered = true;

        signal = setInterval(() => {
          void api<CameraSignal>("GET", `/api/camera-sessions/${id}/signal`)
            .then(async (message) => {
              if (cancelled || !pc || answered || !message.sdp) return;
              await pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
              answered = true;
              setError("");
              // If the answer is applied but no media arrives, the peers could not
              // establish a path. Say so, instead of sitting on "Connecting…".
              clearConnectTimer();
              connectTimer = setTimeout(() => {
                if (!cancelled && !gotTrack) {
                  setError("The camera answered, but no video came through. If the device and this computer are on different networks, set CAMERA_ICE_SERVERS to a TURN server.");
                }
              }, 15_000);
            })
            .catch((failure: Error) => { if (!cancelled) setError(failure.message); });
        }, POLL_MS);
      } catch (failure) {
        closePeer();
        throw failure;
      }
    }

    async function refresh(id: string) {
      const data = await api<{ session: CameraSessionInfo; iceServers: CameraIceServer[] }>(
        "GET", `/api/camera-sessions/${id}`);
      if (cancelled) return;
      sessionRef.current = data.session;
      setSession(data.session);
      if (data.session.status === "active" && !offered) {
        await startViewer(id, data.iceServers);
      }
      if (data.session.status !== "pending" && data.session.status !== "active") {
        stopTimers();
        closePeer();
      }
    }

    async function begin() {
      const existing = await api<{ session: CameraSessionInfo | null; iceServers: CameraIceServer[] }>(
        "GET", `/api/machines/${machine.id}/camera-sessions`);
      if (cancelled) return;
      let current = existing.session;
      if (!current) {
        current = await api<CameraSessionInfo>("POST", `/api/machines/${machine.id}/camera-sessions`);
      }
      if (cancelled) return;
      sessionRef.current = current;
      setSession(current);
      // Start polling first so a failed offer is retried; refresh() also notices
      // the device ending the session.
      poll = setInterval(() => {
        void refresh(current!.id).catch((failure: Error) => { if (!cancelled) setError(failure.message); });
      }, POLL_MS);
      if (current.status === "active") await startViewer(current.id, existing.iceServers);
    }

    void begin().catch((failure: Error) => { if (!cancelled) setError(failure.message); });

    return () => {
      cancelled = true;
      stopTimers();
      closePeer();
      // Closing the viewer ends the session; one that already ended is left alone.
      if (!endedRef.current) void end();
    };
  }, [machine.id, end]);

  async function stopNow() {
    endedRef.current = true;
    const current = sessionRef.current;
    if (current) {
      const ended = await api<{ session: CameraSessionInfo }>("DELETE", `/api/camera-sessions/${current.id}`)
        .catch(() => null);
      sessionRef.current = ended?.session ?? { ...current, status: "ended" };
      setSession(sessionRef.current);
    }
    onClose(false);
  }

  const live = !!stream && session?.status === "active";
  const terminal = !!session && (session.status === "denied" || session.status === "ended" || session.status === "expired");
  const status = statusText(session, live, error);

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Camera aria-hidden />Camera — {displayName(machine)}</DialogTitle>
        <DialogDescription className="flex items-start gap-2">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          Starting this session turns on the camera at that computer. Windows shows its camera indicator, and whoever is using the computer can stop sharing at any time.
        </DialogDescription>
      </DialogHeader>

      <div className="relative grid aspect-video place-items-center overflow-hidden rounded-lg bg-screen text-white">
        <video ref={video} autoPlay playsInline muted className={live ? "h-full w-full object-contain" : "hidden"} />
        {!live && (
          <div role="status" className="max-w-sm p-6 text-center">
            <CameraOff aria-hidden className="mx-auto size-10 text-white/50" />
            <p className="mt-3 text-sm text-white/80">{status}</p>
          </div>
        )}
      </div>

      <p role="status" className="flex items-center gap-2 text-sm">
        <span className="lamp" data-state={statusLamp(session, live)} />
        <span>{status}</span>
      </p>

      <DialogFooter>
        {session && (session.status === "pending" || session.status === "active") && (
          <Button variant="destructive" onClick={() => void stopNow()}>End camera session</Button>
        )}
        {terminal && <Button onClick={onAskAgain}>Start again</Button>}
        {error && !terminal && session?.status === "active" && (
          <Button onClick={onAskAgain}>Try again</Button>
        )}
        <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
      </DialogFooter>
    </>
  );
}
