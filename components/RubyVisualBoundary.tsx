"use client";

import { Component, type ReactNode } from "react";

export function RubyVisualFallback() {
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 0, background: "#020812" }}>
      <img src="/ruby/idle.webp" alt="Ruby" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
    </div>
  );
}

// Graphics are optional. A renderer failure must not unmount chat or voice.
export default class RubyVisualBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.warn("Ruby switched to its fallback visual:", error.message);
  }

  render() {
    return this.state.failed ? <RubyVisualFallback /> : this.props.children;
  }
}
