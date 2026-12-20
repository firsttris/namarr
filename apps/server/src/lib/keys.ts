import { useRef } from "react";

/**
 * Stable React keys for an editable list without ids: a row keeps its key while rows before it
 * are removed, so its fields keep their focus and state (an index as key would hand them on).
 * Call `remove(i)` before the list itself drops row i; new rows at the end get new keys.
 */
export function useListKeys(length: number): { keys: number[]; remove: (index: number) => void } {
  const next = useRef(0);
  const keys = useRef<number[]>([]);
  while (keys.current.length < length) keys.current.push(next.current++);
  if (keys.current.length > length) keys.current.length = length;
  return { keys: keys.current, remove: (index) => void keys.current.splice(index, 1) };
}
