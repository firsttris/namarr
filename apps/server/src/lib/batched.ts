/**
 * Turns "what about this ID?" into one request for all that are asked within the same moment, at most `max` in one:
 * the views ask per tile on screen, the server answers per screenful. What the answer leaves out is null.
 */
export function batched<T>(fetch: (ids: number[]) => Promise<Record<number, T>>, max = 60, wait = 100) {
  type Waiting = { resolve: (value: T | null) => void; reject: (error: unknown) => void };
  let queue = new Map<number, Waiting[]>();
  const flush = () => {
    const asked = queue;
    queue = new Map();
    const ids = [...asked.keys()];
    for (let i = 0; i < ids.length; i += max) {
      const chunk = ids.slice(i, i + max);
      const each = (act: (w: Waiting, id: number) => void) => {
        for (const id of chunk) for (const w of asked.get(id)!) act(w, id);
      };
      fetch(chunk).then(
        (found) => each((w, id) => w.resolve(found[id] ?? null)),
        (error) => each((w) => w.reject(error)),
      );
    }
  };
  return (id: number) =>
    new Promise<T | null>((resolve, reject) => {
      if (!queue.size) setTimeout(flush, wait);
      const list = queue.get(id);
      if (list) list.push({ resolve, reject });
      else queue.set(id, [{ resolve, reject }]);
    });
}
