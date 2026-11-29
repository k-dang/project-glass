export function average(xs: number[]): number {
  if (xs.length === 0) throw new Error("average of an empty array");
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
