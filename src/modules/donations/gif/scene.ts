import type { SKRSContext2D } from '@napi-rs/canvas';
import type { DonationGifOptions } from './options.ts';

export const GIF_WIDTH = 640;
export const GIF_HEIGHT = 260;
export const GIF_FPS = 20;
export const GIF_SECONDS = 4.6;
export const GIF_FRAMES = Math.round(GIF_SECONDS * GIF_FPS);
export const FONT_FAMILY = 'Lilita';

type Ctx = SKRSContext2D;
type Paint = string | ReturnType<Ctx['createLinearGradient']>;
export type DrawFrame = (ctx: Ctx, t: number) => void;

const W = GIF_WIDTH;
const H = GIF_HEIGHT;
/** Centre of the brazier (left) and of the text column (right). */
const FX = 118;
const CX = 425;
/** The goal bar fills between these two seconds. */
const BAR_FROM = 1.5;
const BAR_TO = 2.4;

// ---------- helpers ----------

/** Seeded generator: the same seed gives the same scene, so the same donation gives the same GIF. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(items: readonly T[], r: number): T {
  const item = items[Math.min(items.length - 1, Math.floor(r * items.length))];
  if (item === undefined) throw new Error('pick from an empty list');
  return item;
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const prog = (t: number, start: number, dur: number) => clamp((t - start) / dur);
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
const easeOutBack = (x: number) => 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2;
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;
/** x such that easeOutCubic(x) = y. */
const inverseEaseOutCubic = (y: number) => 1 - Math.cbrt(1 - clamp(y));

function rrect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

interface TextOptions {
  glow?: string | null;
  blur?: number;
  align?: 'center' | 'left' | 'right';
  scale?: number;
  alpha?: number;
}

function text(
  ctx: Ctx,
  str: string,
  x: number,
  y: number,
  size: number,
  fill: Paint,
  opts: TextOptions = {},
): void {
  const { glow = null, blur = 18, align = 'center', scale = 1, alpha = 1 } = opts;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.font = `${size}px ${FONT_FAMILY}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  if (glow !== null) {
    ctx.shadowColor = glow;
    ctx.shadowBlur = blur;
  }
  ctx.fillStyle = fill;
  ctx.fillText(str, 0, 0);
  ctx.restore();
}

function warmGradient(ctx: Ctx, y0: number, y1: number, top = '#ffeeb0', bottom = '#ff8a3d'): Paint {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  return g;
}

// ---------- fixed parts of the scene (same for every GIF) ----------

interface Flake {
  x: number;
  y: number;
  size: number;
  speed: number;
  drift: number;
  phase: number;
}

const SNOW: readonly Flake[] = (() => {
  const r = rng(21);
  return Array.from({ length: 55 }, () => ({
    x: r() * W,
    y: r() * H,
    size: 0.7 + r() * 1.8,
    speed: 14 + r() * 30,
    drift: 3 + r() * 8,
    phase: r() * 6.28,
  }));
})();

interface Tongue {
  color: string;
  off: number;
  w: number;
  h: number;
  sp: number;
  ph: number;
}

const TONGUES: readonly Tongue[] = (() => {
  const r = rng(7);
  const layer = (n: number, color: string, wMul: number, hMul: number): Tongue[] =>
    Array.from({ length: n }, (_, i) => ({
      color,
      off: (i - (n - 1) / 2) * (22 * wMul) + (r() - 0.5) * 6,
      w: (30 + r() * 12) * wMul,
      h: (0.7 + r() * 0.3) * hMul,
      sp: 7 + r() * 6,
      ph: r() * 6.28,
    }));
  return [
    ...layer(5, '#d8361c', 1.0, 1.0),
    ...layer(4, '#ff6a26', 0.85, 0.86),
    ...layer(3, '#ffa53a', 0.7, 0.7),
    ...layer(2, '#ffd66e', 0.55, 0.5),
    ...layer(1, '#fff4c4', 0.5, 0.3),
  ];
})();

interface Ember {
  x: number;
  t0: number;
  life: number;
  vx: number;
  vy: number;
  s: number;
}

const EMBERS: readonly Ember[] = (() => {
  const r = rng(22);
  return Array.from({ length: 34 }, () => ({
    x: r() * 60 - 30,
    t0: r() * 1.6,
    life: 0.9 + r() * 0.9,
    vx: (r() - 0.5) * 34,
    vy: 55 + r() * 55,
    s: 1 + r() * 1.8,
  }));
})();

interface Spark {
  vx: number;
  vy: number;
  c: string;
  w: number;
}

const BURST: readonly Spark[] = (() => {
  const r = rng(23);
  return Array.from({ length: 70 }, () => {
    const a = -Math.PI / 2 + (r() - 0.5) * Math.PI * 1.5;
    const v = 140 + r() * 260;
    return {
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v,
      c: pick(['#fff3b0', '#ffd36b', '#ff9a3a', '#ff6a26'], r()),
      w: 1.5 + r() * 1.5,
    };
  });
})();

const STONE_LINES: readonly (readonly [number, number, number, number])[] = [
  [FX - 56, 200, FX + 56, 200],
  [FX - 24, 188, FX - 26, 200],
  [FX + 18, 188, FX + 20, 200],
  [FX - 4, 200, FX - 2, 215],
  [FX + 36, 200, FX + 32, 214],
  [FX - 40, 200, FX - 36, 214],
];

// ---------- drawing ----------

function drawSnow(ctx: Ctx, t: number): void {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  for (const f of SNOW) {
    const y = ((f.y + f.speed * t) % (H + 8)) - 4;
    const x = f.x + Math.sin(f.phase + t * 1.6) * f.drift;
    // Flakes near the fire melt.
    const melt = clamp((Math.hypot(x - FX, y - 150) - 70) / 60);
    ctx.globalAlpha = 0.75 * melt * (0.4 + 0.6 * (f.size / 2.5));
    ctx.beginPath();
    ctx.arc(x, y, f.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFlame(ctx: Ctx, baseY: number, height: number, t: number): void {
  for (const g of TONGUES) {
    const h =
      height * g.h * (0.82 + 0.12 * Math.sin(t * g.sp + g.ph) + 0.06 * Math.sin(t * g.sp * 2.3 + g.ph));
    const x = FX + g.off * (0.85 + 0.15 * Math.sin(t * 3 + g.ph));
    const sway = Math.sin(t * 5 + g.ph) * 5 + Math.sin(t * 11 + g.ph) * 2;
    const w = g.w;
    ctx.fillStyle = g.color;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, baseY);
    ctx.bezierCurveTo(
      x - w * 0.6,
      baseY - h * 0.35,
      x - w * 0.12 + sway * 0.5,
      baseY - h * 0.65,
      x + sway,
      baseY - h,
    );
    ctx.bezierCurveTo(
      x + w * 0.12 + sway * 0.5,
      baseY - h * 0.65,
      x + w * 0.6,
      baseY - h * 0.35,
      x + w / 2,
      baseY,
    );
    ctx.closePath();
    ctx.fill();
  }
}

function drawBrazier(ctx: Ctx, t: number, heat: number): void {
  ctx.fillStyle = '#2f2a3a';
  for (const dx of [-30, 30]) {
    ctx.beginPath();
    ctx.moveTo(FX + dx - 7, 208);
    ctx.lineTo(FX + dx + 7, 208);
    ctx.lineTo(FX + dx + (dx > 0 ? 12 : -4), 236);
    ctx.lineTo(FX + dx + (dx > 0 ? 2 : -14), 236);
    ctx.closePath();
    ctx.fill();
  }
  const bowl = ctx.createLinearGradient(0, 186, 0, 216);
  bowl.addColorStop(0, '#7a7189');
  bowl.addColorStop(1, '#3a3446');
  ctx.fillStyle = bowl;
  ctx.beginPath();
  ctx.moveTo(FX - 60, 188);
  ctx.lineTo(FX + 60, 188);
  ctx.quadraticCurveTo(FX + 52, 214, FX + 34, 216);
  ctx.lineTo(FX - 34, 216);
  ctx.quadraticCurveTo(FX - 52, 214, FX - 60, 188);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(30,26,40,0.6)';
  ctx.lineWidth = 2;
  for (const [x1, y1, x2, y2] of STONE_LINES) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  ctx.fillStyle = '#9b92ab';
  ctx.beginPath();
  ctx.ellipse(FX, 188, 61, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#3b1d14';
  ctx.beginPath();
  ctx.ellipse(FX, 187, 54, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 9; i++) {
    const a = 0.55 + 0.45 * Math.sin(t * 6 + i * 1.9);
    ctx.fillStyle = `rgba(255,${120 + Math.round(60 * heat)},40,${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(FX - 44 + i * 11, 186.5, 6, 2.6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function heart(ctx: Ctx, x: number, y: number, s: number, color: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.bezierCurveTo(-7, -1, -6, -8, 0, -4);
  ctx.bezierCurveTo(6, -8, 7, -1, 0, 4);
  ctx.fill();
  ctx.restore();
}

function drawStar(ctx: Ctx, x: number, y: number, r: number, color: string): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.shadowColor = 'rgba(255,210,90,0.9)';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMug(ctx: Ctx, cx: number, cy: number, s: number, t: number): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.ellipse(2, 27, 24, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#fff4e6';
  ctx.beginPath();
  ctx.arc(22, 1, 11, -Math.PI / 2.3, Math.PI / 2.3);
  ctx.stroke();
  ctx.fillStyle = '#fff4e6';
  ctx.beginPath();
  ctx.moveTo(-24, -20);
  ctx.lineTo(24, -20);
  ctx.lineTo(20, 17);
  ctx.quadraticCurveTo(19, 24, 12, 24);
  ctx.lineTo(-12, 24);
  ctx.quadraticCurveTo(-19, 24, -20, 17);
  ctx.closePath();
  ctx.fill();
  heart(ctx, 0, 3, 1.5, '#ff6a2b');
  ctx.fillStyle = '#6b3e26';
  ctx.beginPath();
  ctx.ellipse(0, -20, 22, 5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffe2c2';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.ellipse(0, -20, 24, 6, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.5;
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    for (let k = 0; k <= 9; k++) {
      const yy = -29 - k * 2.5;
      const xx = i * 10 + Math.sin(t * 5 + k * 0.55 + i * 1.7) * 3.5;
      if (k === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** When the bar passes 100% (seconds), only if this donation makes the month cross the goal. */
export function goalCrossTime(from: number | null, to: number | null): number | null {
  if (from === null || to === null || from >= 1 || to < 1) return null;
  return BAR_FROM + (BAR_TO - BAR_FROM) * inverseEaseOutCubic((1 - from) / (to - from));
}

/** The scene of the donations GIF: draws the frame at `t` seconds. */
export function createScene(opts: DonationGifOptions): DrawFrame {
  const { goalFrom, goalTo } = opts;
  const hasGoal = goalFrom !== null && goalTo !== null;
  const tCross = goalCrossTime(goalFrom, goalTo);
  const goalAt = (t: number) =>
    goalFrom !== null && goalTo !== null
      ? lerp(goalFrom, goalTo, easeOutCubic(prog(t, BAR_FROM, BAR_TO - BAR_FROM)))
      : 0.5;
  const coffees = Math.min(Math.max(1, Math.round(opts.coffees)), 999);

  return (ctx, t) => {
    const pct = goalAt(t);
    const flare = tCross !== null ? Math.max(0, 1 - Math.abs(t - tCross - 0.25) / 0.6) : 0;
    const heat = clamp(pct, 0, 1.2);

    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#140e22');
    bg.addColorStop(1, '#2e1a32');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const glowR = 110 + heat * 90 + flare * 80 + Math.sin(t * 9) * 6;
    const glow = ctx.createRadialGradient(FX, 165, 10, FX, 165, glowR);
    glow.addColorStop(0, `rgba(255,140,60,${(0.42 + flare * 0.25).toFixed(2)})`);
    glow.addColorStop(1, 'rgba(255,140,60,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    drawSnow(ctx, t);

    // Snowy ground, warmed by the fire.
    ctx.fillStyle = '#dfe8f5';
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.lineTo(0, 230);
    ctx.quadraticCurveTo(W * 0.3, 218, W * 0.55, 228);
    ctx.quadraticCurveTo(W * 0.8, 238, W, 224);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();
    const warm = ctx.createRadialGradient(FX, 236, 5, FX, 236, 120);
    warm.addColorStop(0, 'rgba(255,150,80,0.45)');
    warm.addColorStop(1, 'rgba(255,150,80,0)');
    ctx.fillStyle = warm;
    ctx.fillRect(0, 200, 300, 60);

    drawBrazier(ctx, t, heat);
    drawFlame(ctx, 188, 62 + heat * 62 + flare * 55, t);

    for (const e of EMBERS) {
      const age = (((t - e.t0) % e.life) + e.life) % e.life;
      ctx.globalAlpha = 1 - age / e.life;
      ctx.fillStyle = '#ffb347';
      ctx.beginPath();
      ctx.arc(FX + e.x + e.vx * age, 175 - e.vy * age * (0.6 + heat * 0.6), e.s, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Sparks when the goal is reached.
    if (tCross !== null && t > tCross && t - tCross < 1.6) {
      const age = t - tCross;
      ctx.save();
      ctx.lineCap = 'round';
      for (const b of BURST) {
        const x = FX + b.vx * age;
        const y = 120 + b.vy * age + 160 * age * age;
        ctx.globalAlpha = clamp(1 - age / 1.6);
        ctx.strokeStyle = b.c;
        ctx.lineWidth = b.w;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - b.vx * 0.035, y - (b.vy + 320 * age) * 0.035);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Title.
    const ti = prog(t, 0, 0.5);
    const swap = tCross !== null ? prog(t, tCross, 0.35) : 0;
    const title = opts.kind === 'subscription' ? 'NEW MONTHLY SUPPORTER' : 'THANK YOU!';
    const titleSize = opts.kind === 'subscription' ? 31 : 44;
    if (ti > 0 && swap < 1) {
      text(ctx, title, CX, 39, titleSize, warmGradient(ctx, 19, 59), {
        glow: 'rgba(255,120,40,0.9)',
        blur: 22,
        scale: easeOutBack(ti) * (1 - swap),
        alpha: 1 - swap,
      });
    }
    if (swap > 0) {
      text(ctx, 'GOAL REACHED!', CX, 39, 44, warmGradient(ctx, 19, 59, '#fffbe0', '#ffc23d'), {
        glow: 'rgba(255,200,60,1)',
        blur: 26,
        scale: easeOutBack(swap),
      });
    }

    // Mugs: up to 4, more as one mug and a counter.
    if (opts.kind === 'subscription') {
      const p = prog(t, 0.55, 0.4);
      if (p > 0) {
        drawMug(ctx, CX - 10, 129 + (1 - p) * 18, easeOutBack(p) * 1.1, t);
        const sp = prog(t, 0.85, 0.35);
        if (sp > 0) drawStar(ctx, CX + 30, 107, 13 * easeOutBack(sp), '#ffd36b');
      }
    } else if (coffees <= 4) {
      const x0 = CX - ((coffees - 1) * 74) / 2;
      for (let i = 0; i < coffees; i++) {
        const p = prog(t, 0.55 + i * 0.22, 0.38);
        if (p > 0) drawMug(ctx, x0 + i * 74, 129 + (1 - p) * 18, Math.max(0.01, easeOutBack(p)), t);
      }
    } else {
      const p = prog(t, 0.55, 0.4);
      if (p > 0) drawMug(ctx, CX - 46, 129 + (1 - p) * 18, Math.max(0.01, easeOutBack(p)) * 1.1, t);
      const shown = Math.min(coffees, Math.max(1, Math.ceil(prog(t, 0.75, 0.6) * coffees)));
      if (t >= 0.75) {
        const pop = prog(t, 0.75 + (0.6 * (shown - 1)) / coffees, 0.12);
        text(ctx, `×${shown}`, CX + 34, 131, 50, '#ffd36b', {
          glow: 'rgba(255,190,80,0.8)',
          blur: 14,
          align: 'left',
          scale: 1 + 0.25 * (1 - pop),
        });
      }
    }

    // Goal bar: small label, big number next to it.
    if (hasGoal) {
      const ga = prog(t, 1.3, 0.3);
      if (ga > 0) {
        ctx.save();
        ctx.globalAlpha = ga;
        const bx = 262;
        const bw = 248;
        const by = 194;
        const bh = 20;
        const full = pct >= 1;
        text(ctx, 'MONTHLY GOAL', bx, by - 13, 15, '#ffd9b0', { align: 'left' });
        rrect(ctx, bx, by, bw, bh, bh / 2);
        ctx.fillStyle = 'rgba(255,255,255,0.13)';
        ctx.fill();
        const fw = Math.max(bh, bw * Math.min(pct, 1));
        const g = ctx.createLinearGradient(bx, 0, bx + bw, 0);
        g.addColorStop(0, full ? '#ffc23d' : '#ff5e3a');
        g.addColorStop(1, full ? '#fff3b0' : '#ffd36b');
        ctx.save();
        if (full) {
          ctx.shadowColor = 'rgba(255,200,60,0.9)';
          ctx.shadowBlur = 8 + 6 * Math.sin(t * 6);
        }
        rrect(ctx, bx, by, fw, bh, bh / 2);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.restore();
        if (t >= BAR_TO) {
          const sx = bx + (((t - BAR_TO) * 240) % (fw + 80)) - 40;
          ctx.save();
          rrect(ctx, bx, by, fw, bh, bh / 2);
          ctx.clip();
          const sg = ctx.createLinearGradient(sx - 30, 0, sx + 30, 0);
          sg.addColorStop(0, 'rgba(255,255,255,0)');
          sg.addColorStop(0.5, 'rgba(255,255,255,0.55)');
          sg.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = sg;
          ctx.fillRect(sx - 30, by, 60, bh);
          ctx.restore();
        }
        text(
          ctx,
          `${Math.min(999, Math.round(pct * 100))}%`,
          bx + bw + 14,
          by + bh / 2 + 1,
          32,
          full ? '#fff3b0' : '#ffffff',
          {
            align: 'left',
            glow: full ? 'rgba(255,200,60,0.9)' : null,
            blur: 12,
          },
        );
        ctx.restore();
      }
    }
  };
}
