/** Lets waiting requests in between when a long loop has held the event loop for 25 ms. */
export function pacer(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < 25) return;
    await new Promise((resolve) => setImmediate(resolve));
    since = performance.now();
  };
}
