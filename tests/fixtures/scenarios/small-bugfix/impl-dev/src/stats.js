// Basic statistics helpers.
export function sum(xs) {
  return xs.reduce((a, b) => a + b, 0);
}

export function average(xs) {
  if (xs.length === 0) return 0;
  return sum(xs) / xs.length;
}
