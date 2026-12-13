export function formatCreditsRemaining(balanceMicro: number, scale: number): string {
  if (balanceMicro <= 0 || scale <= 0) return "0.00";
  const value = balanceMicro / scale;
  if (value < 0.01) return "< 0.01";
  return value.toFixed(2);
}

export function formatCreditsTotal(initialGrantMicro: number, scale: number): string {
  if (initialGrantMicro <= 0 || scale <= 0) return "0";
  const value = initialGrantMicro / scale;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function creditsProgressPercent(balanceMicro: number, initialGrantMicro: number): number {
  if (initialGrantMicro <= 0 || balanceMicro <= 0) return 0;
  return Math.max(0, Math.min(100, (balanceMicro / initialGrantMicro) * 100));
}
