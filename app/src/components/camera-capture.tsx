"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, ShieldCheck, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { CameraIceServer, CameraSessionInfo, CameraSignal } from "@/lib/camera";
import { waitForIce } from "@/lib/webrtc";

type Phase = "loading" | "ready" | "starting" | "waiting" | "live" | "ended" | "error";

interface Capture {
  session: CameraSessionInfo;
  iceServers: CameraIceServer[];
}

const SIGNAL_MS = 1_000;
const HEARTBEAT_MS = 10_000;

function messageFor(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera access was blocked. In Windows, open Settings > Privacy & security > Camera and allow your browser, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No camera was found on this computer.";
  }
  if (name === "NotReadableError") {
    return "The camera is already in use by another app. Close it and try again.";
  }
  return (error as Error)?.message || "Could not start the camera.";
}

/**
 * The page on the device. The camera companion opens it after the administrator
 * starts a session; no local approval is involved. The page turns the camera on
 * automatically with the browser's getUserMedia, so Windows privacy settings and
 * the visible camera indicator still apply normally. A Stop button is always
 * available to the person sitting at the computer.
 */
export function CameraCapture({ token }: { token: string }) {
  const [capture, setCapture] = useState<Capture | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<MediaStream | null>(null);

  const video = useRef<HTMLVideoElement>(null);
  const peer = useRef<RTCPeerConnection | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const signalTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const heartbeatTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const started = useRef(false);
  const starting = useRef(false);
  const stopped = useRef(false);
  const loaded = useRef(false);
  const answered = useRef(false);
  const negotiating = useRef(false);

  useEffect(() => {
    if (video.current) video.current.srcObject = preview;
  }, [preview]);

  const notifyEnd = useCallback(() => {
    void fetch(`/api/camera/capture/${encodeURIComponent(token)}/end`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => {});
  }, [token]);

  const teardown = useCallback(() => {
    if (signalTimer.current) clearInterval(signalTimer.current);
    if (heartbeatTimer.current) clearInterval(heartbeatTimer.current);
    signalTimer.current = null;
    heartbeatTimer.current = null;
    peer.current?.close();
    peer.current = null;
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
    setPreview(null);
  }, []);

  const stopSharing = useCallback((notify = true) => {
    if (stopped.current) return;
    stopped.current = true;
    teardown();
    setPhase("ended");
    if (notify) notifyEnd();
  }, [notifyEnd, teardown]);

  // Closing or navigating away ends the session, whether or not the camera was
  // started: an accepted link must not stay open just because it was ignored.
  useEffect(() => {
    const leave = () => { if (loaded.current) stopSharing(true); };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      if (loaded.current) stopSharing(true);
    };
  }, [stopSharing]);

  // Keep the session alive while this page is open, even if the camera failed
  // to start. Otherwise the server's stale sweep could end it while a Windows
  // permission prompt or a retry is still on screen.
  useEffect(() => {
    if (!capture || phase === "ended") return;
    heartbeatTimer.current = setInterval(() => {
      void api("POST", `/api/camera/capture/${encodeURIComponent(token)}/heartbeat`)
        .catch((failure: { status?: number }) => {
          if (failure.status === 410 || failure.status === 404) stopSharing(false);
        });
    }, HEARTBEAT_MS);
    return () => {
      if (heartbeatTimer.current) clearInterval(heartbeatTimer.current);
      heartbeatTimer.current = null;
    };
  }, [capture, phase, token, stopSharing]);

  const pollSignal = useCallback(async () => {
    if (!peer.current || answered.current || negotiating.current || stopped.current) return;
    negotiating.current = true;
    try {
      const message = await api<CameraSignal>("GET", `/api/camera/capture/${encodeURIComponent(token)}/signal`);
      if (message.status !== "active") {
        stopSharing(false);
        return;
      }
      if (!message.sdp) return;
      const pc = peer.current;
      await pc.setRemoteDescription({ type: "offer", sdp: message.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIce(pc);
      if (stopped.current) return;
      await api("POST", `/api/camera/capture/${encodeURIComponent(token)}/answer`, {
        sdp: pc.localDescription?.sdp,
        ice: [],
      });
      answered.current = true;
      setPhase("waiting");
    } catch (failure) {
      const status = (failure as { status?: number }).status;
      if (status === 410 || status === 404) {
        stopSharing(false);
      } else if (!stopped.current) {
        setError(messageFor(failure));
      }
    } finally {
      negotiating.current = false;
    }
  }, [token, stopSharing]);

  const startSharing = useCallback(async (target: Capture | null) => {
    if (!target || started.current || starting.current || stopped.current) return;
    starting.current = true;
    setError("");
    setPhase("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("This browser cannot access the camera. Open this page in Microsoft Edge or Google Chrome.");
      }
      const media = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15, max: 24 } },
        audio: false,
      });
      if (stopped.current) {
        for (const track of media.getTracks()) track.stop();
        return;
      }
      stream.current = media;
      setPreview(media);
      started.current = true;

      const mediaTrack = media.getVideoTracks()[0];
      mediaTrack?.addEventListener("ended", () => stopSharing(true));

      const pc = new RTCPeerConnection({ iceServers: target.iceServers });
      peer.current = pc;
      for (const track of media.getTracks()) pc.addTrack(track, media);
      pc.onconnectionstatechange = () => {
        if (stopped.current) return;
        if (pc.connectionState === "connected") {
          setError("");
          setPhase("live");
        } else if (pc.connectionState === "failed") {
          teardown();
          started.current = false;
          stopped.current = false;
          answered.current = false;
          negotiating.current = false;
          setError("The video connection failed. Ask the administrator to try again.");
          setPhase("error");
        }
      };

      setPhase("waiting");
      signalTimer.current = setInterval(() => void pollSignal(), SIGNAL_MS);
      void pollSignal();
    } catch (failure) {
      setError(messageFor(failure));
      setPhase("error");
      teardown();
      started.current = false;
    } finally {
      starting.current = false;
    }
  }, [pollSignal, stopSharing, teardown]);

  // Administrator-initiated: a valid link starts the camera without waiting for
  // anyone at the computer to press a button. Windows and the browser may still
  // show their own camera permission/indicator; that cannot be bypassed by a web
  // page. If start-up fails, the Try again button below is a user gesture.
  useEffect(() => {
    let cancelled = false;
    api<Capture>("GET", `/api/camera/capture/${encodeURIComponent(token)}`)
      .then((data) => {
        if (cancelled) return;
        loaded.current = true;
        setCapture(data);
        setPhase("ready");
        void startSharing(data);
      })
      .catch((failure: Error) => {
        if (cancelled) return;
        setError(failure.message);
        setPhase("error");
      });
    return () => { cancelled = true; };
  }, [token, startSharing]);

  function retry() {
    if (!capture) return;
    setError("");
    started.current = false;
    stopped.current = false;
    answered.current = false;
    negotiating.current = false;
    void startSharing(capture);
  }

  const live = phase === "live";
  const machine = capture?.session.machine_name ?? "this computer";
  const canStop = phase === "starting" || phase === "waiting" || phase === "live" || phase === "error";

  return (
    <main className="grid min-h-dvh place-items-center bg-muted/40 p-4">
      <section className="w-full max-w-2xl rounded-xl border bg-popover p-5 shadow-sm">
        <header className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><Camera aria-hidden /></span>
          <div>
            <h1 className="font-label text-xl font-semibold">Camera sharing</h1>
            <p className="text-sm text-muted-foreground">{machine}</p>
          </div>
        </header>

        <p className="mt-4 flex items-start gap-2 rounded-lg border bg-background p-3 text-sm text-muted-foreground">
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          The administrator has started a camera session on this computer. The camera turns on automatically while this page is open. Windows shows its camera indicator, and you can stop sharing at any time.
        </p>

        {error && <p role="alert" className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}

        <div className="relative mt-4 grid aspect-video place-items-center overflow-hidden rounded-lg bg-screen text-white">
          <video ref={video} autoPlay playsInline muted className={preview ? "h-full w-full object-contain" : "hidden"} />
          {!preview && (
            <div className="max-w-sm p-6 text-center">
              <CameraOff aria-hidden className="mx-auto size-10 text-white/50" />
              <p className="mt-3 text-sm text-white/80">
                {phase === "loading" && "Checking this camera link…"}
                {phase === "ready" && "Opening the camera…"}
                {phase === "starting" && "Waiting for camera permission…"}
                {phase === "error" && "The camera is not sharing."}
                {phase === "ended" && "Sharing has stopped."}
              </p>
            </div>
          )}
        </div>

        <p role="status" className="mt-3 flex items-center gap-2 text-sm">
          <span className="lamp" data-state={live ? "online" : phase === "waiting" ? "unknown" : "offline"} />
          <span>
            {phase === "loading" && "Checking this camera link…"}
            {phase === "ready" && "Starting the camera automatically…"}
            {phase === "starting" && "Starting the camera…"}
            {phase === "waiting" && "Camera on. Connecting to the administrator."}
            {phase === "live" && "Camera is live. The Windows camera indicator is on."}
            {phase === "ended" && "Sharing stopped. You can close this window."}
            {phase === "error" && "The camera is not sharing."}
          </span>
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          {canStop && <Button variant="destructive" onClick={() => stopSharing(true)}><Square aria-hidden />Stop sharing</Button>}
          {phase === "error" && capture && (
            <Button variant="outline" onClick={retry}>Try again</Button>
          )}
        </div>
      </section>
    </main>
  );
}
