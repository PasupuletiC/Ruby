"use client";
// Camera + hand gestures. Runs entirely in the browser with Google MediaPipe's
// gesture recognizer; video never leaves the PC except the single frame sent
// with a message (so Ruby can "look") while the camera is on.
//   ✋ open palm (hold)  -> start listening
//   ✊ closed fist        -> stop talking / listening
//   ✌️ victory            -> switch FIGURE / HUD
//   👍 thumbs up          -> "yes" (e.g. to confirm an email draft)
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

const WASM = "/mediapipe";
const MODEL = "/mediapipe/gesture_recognizer.task";

export type Gesture = "Open_Palm" | "Closed_Fist" | "Victory" | "Thumb_Up";
export type CameraHandle = { snapshot: () => string | undefined; video: () => HTMLVideoElement | null };

const LABEL: Record<string, string> = { Open_Palm: "✋ listening", Closed_Fist: "✊ stop", Victory: "✌️ switch view", Thumb_Up: "👍 yes" };

const RubyCamera = forwardRef<CameraHandle, { on: boolean; onGesture: (g: Gesture) => void; onError: (m: string) => void }>(
  function RubyCamera({ on, onGesture, onError }, ref) {
    const video = useRef<HTMLVideoElement>(null);
    const [seen, setSeen] = useState("");
    const gestureCb = useRef(onGesture);
    gestureCb.current = onGesture;

    useImperativeHandle(ref, () => ({
      snapshot() {
        const v = video.current;
        if (!on || !v || !v.videoWidth) return undefined;
        const c = document.createElement("canvas");
        const s = Math.min(1, 640 / v.videoWidth);
        c.width = v.videoWidth * s; c.height = v.videoHeight * s;
        c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
        return c.toDataURL("image/jpeg", 0.75);
      },
      video: () => (on && video.current?.videoWidth ? video.current : null),
    }), [on]);

    useEffect(() => {
      if (!on) return;
      let stream: MediaStream | null = null, raf = 0, dead = false, rec: any = null;
      let current = "", since = 0, fired = "";
      (async () => {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" } });
          if (dead) return;
          video.current!.srcObject = stream;
          await video.current!.play();
          const { FilesetResolver, GestureRecognizer } = await import("@mediapipe/tasks-vision");
          const fileset = await FilesetResolver.forVisionTasks(WASM);
          rec = await GestureRecognizer.createFromOptions(fileset, { baseOptions: { modelAssetPath: MODEL, delegate: "GPU" }, runningMode: "VIDEO", numHands: 1 });
          let last = 0;
          const loop = (now: number) => {
            if (dead) return;
            const v = video.current!;
            if (now - last > 90 && v.readyState >= 2) {
              last = now;
              const r = rec.recognizeForVideo(v, now);
              const top = r.gestures?.[0]?.[0];
              const g = top && top.score > 0.6 ? top.categoryName : "";
              if (g !== current) { current = g; since = now; if (!g) fired = ""; }
              // hold a gesture briefly so passing hands don't trigger it
              const hold = g === "Open_Palm" ? 500 : 350;
              if (g && g in LABEL && g !== fired && now - since > hold) {
                fired = g;
                setSeen(LABEL[g]);
                setTimeout(() => setSeen(""), 1500);
                gestureCb.current(g as Gesture);
              }
            }
            raf = requestAnimationFrame(loop);
          };
          raf = requestAnimationFrame(loop);
        } catch (e) {
          onError((e as Error).name === "NotAllowedError" ? "Camera permission was refused." : `Camera problem: ${(e as Error).message}`);
        }
      })();
      return () => {
        dead = true;
        cancelAnimationFrame(raf);
        rec?.close?.();
        stream?.getTracks().forEach((t) => t.stop());
      };
    }, [on, onError]);

    if (!on) return null;
    return (
      <div className="ruby-cam">
        <video ref={video} muted playsInline aria-label="Your camera" />
        {seen && <div className="ruby-cam-gesture">{seen}</div>}
      </div>
    );
  },
);

export default RubyCamera;
