export type NamarrEvent =
  | { type: "job.progress"; jobId: number; status: string; done: number; total: number }
  /** Bytes written by a running job: `done` / `total` over all its files, `file` the current one. */
  | { type: "job.bytes"; jobId: number; file: string; done: number; total: number }
  | { type: "item.updated"; jobId: number; itemIds: number[] }
  | { type: "inbox.added"; itemIds: number[] }
  | { type: "watch.detected"; watchFolderId: number; path: string }
  | { type: "library.updated" }
  /** Removing tracks: a file moved on. */
  | { type: "tracks.progress" }
  | { type: "convert.progress" }
  /** Checking or changing subtitle times: it moved on. */
  | { type: "subsync.progress" }
  | { type: "quasarr.updated" }
  /** The file check moved on. */
  | { type: "checksums.progress" };

type Listener = (event: NamarrEvent) => void;

/** In-process pub/sub feeding the SSE route. */
export class EventBus {
  private readonly listeners = new Set<Listener>();

  emit(event: NamarrEvent): void {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch {
        // one broken subscriber must not stop the others
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get size(): number {
    return this.listeners.size;
  }
}

/** More than the 1 KiB a proxy typically collects before it passes a response on. */
const OPENING_BYTES = 2048;

/** Server-Sent Events stream: one `event:` per message, keep-alive comments every 25 s. `allowed` is asked
 * before each of them: a removed token or an ended session closes the stream. */
export function sseResponse(
  bus: EventBus,
  signal: AbortSignal,
  { keepAliveMs = 25_000, allowed = () => true }: { keepAliveMs?: number; allowed?: () => boolean } = {},
): Response {
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        if (!allowed()) return cleanup();
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const cleanup = () => {
        unsubscribe();
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      // Padded: behind a proxy that waits for the first bytes, the UI would say "disconnected" until a keep-alive
      send(`retry: 3000\n: connected${" ".repeat(OPENING_BYTES)}\n\n`);
      unsubscribe = bus.subscribe((e) => send(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
      timer = setInterval(() => send(": keep-alive\n\n"), keepAliveMs);
      signal.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      unsubscribe();
      if (timer) clearInterval(timer);
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // nginx: do not buffer the stream
      "x-accel-buffering": "no",
    },
  });
}
