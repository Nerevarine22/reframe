import type { LaneItem } from './store';

export type TransitionStyle = 'black' | 'white' | 'curtain';
type Span = { startMs: number; endMs: number };

function visibleSpans(startMs: number, endMs: number, items: LaneItem[]): Span[] {
  const spans: Span[] = [];
  let from = startMs;
  const cuts = items.filter(it => it.kind === 'trim' && it.endMs > startMs && it.startMs < endMs)
    .sort((a, b) => a.startMs - b.startMs);
  for (const cut of cuts) {
    if (cut.startMs > from) spans.push({ startMs: from, endMs: cut.startMs });
    from = Math.max(from, cut.endMs);
  }
  if (from < endMs) spans.push({ startMs: from, endMs });
  return spans;
}

function elapsed(spans: Span[], ms: number) {
  return spans.reduce((sum, span) => sum + Math.max(0, Math.min(ms, span.endMs) - span.startMs), 0);
}

// Centre on the playhead in kept footage, including both sides of a removed range.
export function transitionRange(at: number, duration: number, items: LaneItem[]): Span | null {
  const spans = visibleSpans(0, duration, items);
  const total = elapsed(spans, duration);
  if (!total) return null;
  const len = Math.min(600, total);
  const start = Math.max(0, Math.min(total - len, elapsed(spans, at) - len / 2));
  function sourceTime(time: number, isEnd: boolean) {
    for (const span of spans) {
      const length = span.endMs - span.startMs;
      if (time < length || (isEnd && time === length)) return span.startMs + time;
      time -= length;
    }
    return spans[spans.length - 1].endMs;
  }
  return { startMs: sourceTime(start, false), endMs: sourceTime(start + len, true) };
}

export function drawTimelineTransition(ctx: CanvasRenderingContext2D, items: LaneItem[], ms: number, w: number, h: number) {
  const item = items.find(it => it.kind === 'transition' && ms >= it.startMs && ms < it.endMs);
  if (!item) return;
  const spans = visibleSpans(item.startMs, item.endMs, items);
  const duration = elapsed(spans, item.endMs);
  if (!duration) return;
  const progress = elapsed(spans, ms) / duration;
  const coverage = 1 - Math.abs(2 * progress - 1);
  ctx.save();
  ctx.fillStyle = item.transitionStyle === 'white' ? '#fff' : '#000';
  if (item.transitionStyle === 'curtain') {
    ctx.fillRect(progress < 0.5 ? w * (1 - coverage) : 0, 0, w * coverage, h);
  } else {
    ctx.globalAlpha *= coverage;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}
