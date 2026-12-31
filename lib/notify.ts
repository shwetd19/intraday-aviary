/** Optional phone alerts via ntfy.sh. Off unless NOTIFY_NTFY_TOPIC is set. Messages are generic (no balances, names or symbols).
 *  Pick a long random topic name: anyone who knows the topic can read it. Never throws. */
const sent = new Set<string>();

export async function notifyOnce(key: string, title: string, message: string): Promise<void> {
  const topic = process.env.NOTIFY_NTFY_TOPIC;
  if (!topic || sent.has(key)) return;
  sent.add(key);
  try {
    await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: "POST",
      headers: { Title: title, Priority: "high" },
      body: message,
      signal: AbortSignal.timeout(5000),
    });
  } catch { /* an alert failure must never affect trading */ }
}
