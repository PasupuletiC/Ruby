export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.RUBY_BACKGROUND !== "off") {
    const { startScheduler } = await import("./lib/scheduler");
    startScheduler();
    const { startTelegram } = await import("./lib/telegram");
    startTelegram();
    const { startMailWatch } = await import("./lib/mailwatch");
    startMailWatch();
    if (process.env.RUBY_CLOUD !== "1") {
      const { startFileIndex } = await import("./lib/fileindex");
      startFileIndex();
    }
  }
}
