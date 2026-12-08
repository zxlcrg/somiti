/**
 * Sends a short operator alert to a phone, through ntfy (https://ntfy.sh or a
 * self-hosted server). Set ALERT_NTFY_URL to the topic URL, for example
 * https://ntfy.sh/somiti-<long-random-string>. Without it, alerts only go to
 * the server log.
 *
 * The same alert key is sent at most once every ALERT_REPEAT_MINUTES, so a
 * failing page can't flood the phone. Alerts never include member data: only
 * where it happened, the error's kind and a reference to look up in the log.
 */

const REPEAT_MINUTES = 15;
const lastSent = new Map<string, number>();

export async function sendAlert(key: string, title: string, body: string): Promise<void> {
  const url = process.env.ALERT_NTFY_URL;
  if (!url) return;
  const now = Date.now();
  const last = lastSent.get(key);
  if (last !== undefined && now - last < REPEAT_MINUTES * 60_000) return;
  // Claimed before sending so parallel failures send one alert, released if the send fails.
  lastSent.set(key, now);
  if (lastSent.size > 500) lastSent.clear();
  try {
    const res = await fetch(url, {
      method: "POST",
      body: body.slice(0, 1000),
      headers: { Title: title.slice(0, 120), Priority: "high", Tags: "warning" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  } catch (err) {
    lastSent.delete(key);
    console.error("[alert] could not send:", err instanceof Error ? err.message : err);
  }
}
