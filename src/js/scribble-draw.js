// Drawing scribble strokes. Strokes are stored in page-relative coordinates (0–1 of the
// page as displayed), so they stay put at any zoom and print at any resolution.
// stroke = { t: 'pen' | 'hl', c: '#rrggbb', w: width as a fraction of page width, p: [[x, y], ...] }
export const PEN_WIDTH = 0.0026;
export const HIGHLIGHTER_WIDTH = 0.016;
export const HIGHLIGHTER_ALPHA = 0.32;

export function strokePath(ctx, pts, w, h) {
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
    ctx.lineTo(pts[0][0] * w + 0.01, pts[0][1] * h);
    return;
  }
  ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0] * w, pts[i][1] * h, mx * w, my * h);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0] * w, last[1] * h);
}

export function drawStroke(ctx, s, w, h) {
  if (!s || !s.p || !s.p.length) return;
  ctx.save();
  ctx.lineCap = s.t === 'hl' ? 'butt' : 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.c || '#D9443A';
  ctx.lineWidth = Math.max(0.6, (s.w || PEN_WIDTH) * w);
  if (s.t === 'hl') {
    ctx.globalAlpha = HIGHLIGHTER_ALPHA;
    ctx.globalCompositeOperation = 'multiply';
  }
  strokePath(ctx, s.p, w, h);
  ctx.stroke();
  ctx.restore();
}

export function drawStrokes(ctx, strokes, w, h) {
  // Highlighter first so ink stays on top
  for (const s of strokes) if (s.t === 'hl') drawStroke(ctx, s, w, h);
  for (const s of strokes) if (s.t !== 'hl') drawStroke(ctx, s, w, h);
}
