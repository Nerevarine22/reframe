export const joinTransitions = {
  cut: 'Без переходу',
  fade: 'Плавне змішування',
  fadeblack: 'Через чорний',
  wipeleft: 'Шторка вліво'
} as const;
export type JoinTransition = keyof typeof joinTransitions;

// Allow at most half of each clip at either end, including short middle clips.
export function overlapFrames(firstMs: number, secondMs: number) {
  return Math.min(15, ...[firstMs, secondMs].map(ms => Math.floor(Math.round(ms * 30 / 1000) / 2)));
}
