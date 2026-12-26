export const PROJECT_COLORS = [
  'hsl(200, 75%, 50%)',
  'hsl(340, 70%, 55%)',
  'hsl(42, 85%, 50%)',
  'hsl(170, 55%, 48%)',
  'hsl(188, 70%, 42%)',
  'hsl(145, 58%, 42%)',
  'hsl(24, 85%, 52%)',
  'hsl(8, 75%, 55%)',
  'hsl(88, 60%, 42%)',
  'hsl(328, 65%, 58%)',
  'hsl(265, 65%, 58%)',
  'hsl(275, 55%, 58%)',
];

export function getNextAvailableColor(usedColors: string[]): string {
  for (const color of PROJECT_COLORS) {
    if (!usedColors.includes(color)) return color;
  }
  return PROJECT_COLORS[usedColors.length % PROJECT_COLORS.length];
}
