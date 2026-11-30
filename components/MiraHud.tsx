"use client";

// WebGL + three.js must never render on the server.
import dynamic from "next/dynamic";

const MiraWorld = dynamic(() => import("./MiraWorld"), { ssr: false }) as React.ComponentType<{ state?: string; onTap?: () => void }>;

export default function MiraHud(props: { state?: string; onTap?: () => void }) {
  return <MiraWorld {...props} />;
}
