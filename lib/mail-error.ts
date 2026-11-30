// Turn IMAP failures into useful explanations without exposing credentials.
export function mailErrorMessage(error: unknown): string {
  const e = error as { authenticationFailed?: boolean; code?: string; message?: string } | null;
  if (e?.authenticationFailed) {
    return "Gmail rejected Ruby's saved email login (invalid credentials). Check EMAIL_USER and replace EMAIL_APP_PASSWORD in .env.local with a valid Google app password, then restart Ruby. The inbox could not be read.";
  }
  if (["ENOTFOUND", "EAI_AGAIN"].includes(e?.code || "")) {
    return "Ruby could not find the email server. Check this PC's internet connection and EMAIL_IMAP_HOST, then try again.";
  }
  if (["ETIMEDOUT", "ETIMEOUT", "ECONNRESET", "ECONNREFUSED"].includes(e?.code || "")) {
    return "Ruby's connection to the email server failed or timed out. Check this PC's connection and try again.";
  }
  return e?.message || "Ruby could not read the inbox; the email server returned no error details.";
}
