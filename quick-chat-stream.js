import { consumeSSEStream } from "./sse.js";
import { isTerminalRunEvent } from "./chat-state.js";

export class ChatStreamError extends Error {
  constructor(message, { status = 0, permanent = false } = {}) {
    super(message);
    this.name = "ChatStreamError";
    this.status = status;
    this.permanent = permanent;
  }
}

/**
 * Follows one chat run until it reaches a terminal event, resuming from the last committed sequence
 * after a dropped connection. Resolves with { outcome, lastSequence }:
 *   "terminal"  a run.* terminal event was delivered
 *   "snapshot"  the server asked for a fresh snapshot (cursor expired)
 *   "ended"     the stream closed cleanly without a terminal event (caller should GET the run)
 *   "aborted"   the caller aborted
 */
export async function followChatRun({
  url,
  headers,
  after = 0,
  onEvent,
  signal,
  fetchImpl = globalThis.fetch,
  maxRetries = 4,
  maxCleanCloses = 8,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let cursor = Math.max(0, Number(after) || 0);
  let failures = 0;
  let cleanCloses = 0;
  while (!signal?.aborted) {
    let outcome = null;
    try {
      const target = new URL(url);
      target.searchParams.set("after", String(cursor));
      const requestHeaders = new Headers(typeof headers === "function" ? headers() : headers || {});
      requestHeaders.set("Accept", "text/event-stream");
      const response = await fetchImpl(target, { headers: requestHeaders, credentials: "omit", signal });
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        throw new ChatStreamError(`Chat stream rejected (${response.status})`, { status: response.status, permanent: true });
      }
      if (response.status === 410) return { outcome: "snapshot", lastSequence: cursor };
      if (!response.ok || !response.body) throw new ChatStreamError(`Chat stream HTTP ${response.status}`, { status: response.status });
      failures = 0;
      const startedAt = cursor;
      await consumeSSEStream(response.body, async (record) => {
        if (outcome) return;
        if (record.type === "snapshot.required") { outcome = "snapshot"; return; }
        let envelope;
        try { envelope = JSON.parse(record.data); } catch { throw new ChatStreamError("Malformed chat event"); }
        const sequence = Number(envelope?.sequence);
        if (Number.isSafeInteger(sequence) && sequence <= cursor) return; // replayed after a reconnect
        if (Number.isSafeInteger(sequence)) cursor = sequence;
        await onEvent(envelope);
        if (isTerminalRunEvent(envelope?.type)) outcome = "terminal";
      });
      if (outcome) return { outcome, lastSequence: cursor };
      // The server closed a still-active stream. Reconnect from the cursor a bounded number of times;
      // if it keeps closing without progress, hand back to the caller to read the authoritative run state.
      if (cursor === startedAt) failures += 1;
      if (failures > maxRetries || ++cleanCloses > maxCleanCloses) return { outcome: "ended", lastSequence: cursor };
      await wait(Math.min(2000, 200 * cleanCloses));
      continue;
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") return { outcome: "aborted", lastSequence: cursor };
      if (outcome) return { outcome, lastSequence: cursor };
      if (error?.permanent) throw error;
      failures += 1;
      if (failures > maxRetries) throw error;
      await wait(Math.min(8000, 400 * 2 ** (failures - 1)));
    }
  }
  return { outcome: "aborted", lastSequence: cursor };
}
