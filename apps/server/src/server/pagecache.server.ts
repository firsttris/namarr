/**
 * Drops a file's pages from the page cache, so that it is read from the disk again and the night does not push out
 * what others use. Linux with glibc only (the images and the AppImage); elsewhere undefined.
 */
export async function pageCacheDropper(): Promise<((fd: number, offset: number, length: number) => void) | undefined> {
  if (process.platform !== "linux") return undefined;
  try {
    const { dlopen } = await import("bun:ffi");
    const { symbols } = dlopen("libc.so.6", { posix_fadvise: { args: ["i32", "i64", "i64", "i32"], returns: "i32" } });
    const DONTNEED = 4;
    return (fd, offset, length) => void symbols.posix_fadvise(fd, offset, length, DONTNEED);
  } catch {
    return undefined;
  }
}
