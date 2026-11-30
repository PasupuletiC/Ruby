// Only these existing tools can be sent to the owner's PC. Never accept code.
export const desktopTools = new Set([
  "open_website", "open_app", "open_file", "find_files", "media", "read_screen",
  "system_status", "clipboard", "lock_pc", "screen_elements", "click_element",
  "type_text", "press_keys", "scroll_screen", "search_my_files", "whatsapp_message",
  "phone_status", "phone_ring", "phone_sms", "phone_call", "phone_send", "phone_message",
]);

export async function onDesktop(name, input, ctx) {
  if (process.env.RUBY_CLOUD !== "1" || !desktopTools.has(name)) return null;
  if (!process.env.RUBY_COMPANION_TOKEN) return { result: { error: "The PC companion is not configured." }, verified: false };
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/__ruby_companion/request`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RUBY_INTERNAL_TOKEN}` },
      body: JSON.stringify({ name, input, ctx: { mission: ctx.mission } }),
      signal: AbortSignal.timeout(50000),
    });
    if (!response.ok) throw new Error("PC connection unavailable");
    return await response.json();
  } catch {
    return { result: { error: "The PC did not answer. Check that Ruby and the companion are running on it. Do not assume the action completed or retry it automatically." }, verified: false };
  }
}
