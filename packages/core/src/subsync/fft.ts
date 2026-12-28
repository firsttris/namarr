/** Iterative radix-2 FFT in place; the length is a power of two. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const step = (sign * 2 * Math.PI) / size;
    const cos = new Float64Array(half);
    const sin = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      cos[k] = Math.cos(step * k);
      sin[k] = Math.sin(step * k);
    }
    for (let at = 0; at < n; at += size)
      for (let k = 0; k < half; k++) {
        const a = at + k;
        const b = a + half;
        const x = re[b]! * cos[k]! - im[b]! * sin[k]!;
        const y = re[b]! * sin[k]! + im[b]! * cos[k]!;
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a] = re[a]! + x;
        im[a] = im[a]! + y;
      }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! / n;
      im[i] = im[i]! / n;
    }
}

/** The spectra of two real signals at once. */
export function twoSpectra(a: Float64Array, b: Float64Array, size: number) {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  re.set(a);
  im.set(b);
  fft(re, im);
  const first = { re: new Float64Array(size), im: new Float64Array(size) };
  const second = { re: new Float64Array(size), im: new Float64Array(size) };
  for (let k = 0; k < size; k++) {
    const m = (size - k) % size;
    first.re[k] = (re[k]! + re[m]!) / 2;
    first.im[k] = (im[k]! - im[m]!) / 2;
    second.re[k] = (im[k]! + im[m]!) / 2;
    second.im[k] = (re[m]! - re[k]!) / 2;
  }
  return { first, second };
}
