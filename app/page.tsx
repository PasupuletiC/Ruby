import RubyAssistant from "@/components/RubyAssistant";
import MiraOverviewPanel from "@/components/MiraOverviewPanel";

export default function Home() {
  return (
    <main id="main" style={{ position: "relative", height: "100vh", minHeight: 620, overflow: "hidden" }}>
      {/* Top-left overview HUD: clock, weather, on this day */}
      <MiraOverviewPanel />
      <RubyAssistant />
    </main>
  );
}
