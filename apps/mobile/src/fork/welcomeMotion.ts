// The CX nebula intro's motion, driving upstream's layer slots with fork/welcome-art.py's art:
// horizon = nebula, orbits = glow behind CX, light/trail = star glint and spike, spark = meteor.
// Frame 0 must match the launch splash, which welcome-art.py draws with the FRAME0 numbers.
import { layers } from "@t3tools/client-runtime/welcome-motion";

type Layer = (typeof layers)[number];

// Glints in the 640 × 380 art at its resting place: x, y, start (ms), size, spike angle.
// The first three sit on the photo's brightest stars.
const glints = [
  [177, 112, 320, 2.4, 0],
  [90, 235, 520, 2.0, 1.5708],
  [534, 291, 700, 1.8, 0],
  [470, 70, 860, 1.6, 0.7854],
  [586, 150, 1010, 1.9, 1.5708],
  [118, 62, 1160, 1.5, 0],
  [420, 252, 1290, 1.4, 0.7854],
  [244, 318, 1420, 1.5, 1.5708],
] as const;

// Shooting star: from, to (art units), start and length (ms).
const meteor = { x0: 70, y0: 26, x1: 318, y1: 78, start: 640, length: 820 } as const;

/** Frame 0, which the launch splash is drawn as (fork/welcome-art.py repeats these numbers). */
export const FRAME0 = { rise: 32, nebulaOpacity: 0.35, nebulaScale: 1.08 } as const;

function step(ms: number, begin: number, length: number) {
  "worklet";
  return Math.max(0, Math.min(1, (ms - begin) / length));
}
function smooth(t: number) {
  "worklet";
  return t * t * (3 - 2 * t);
}
function ease(t: number) {
  "worklet";
  return 1 - (1 - t) ** 3;
}

export function motion(layer: Layer, ms: number) {
  "worklet";
  const position = (
    x: number,
    y: number,
    opacity: number,
    scaleX = 1,
    scaleY = scaleX,
    rotation = 0,
  ) => ({ x: x - layer.width / 2, y: y - layer.height / 2, opacity, scaleX, scaleY, rotation });
  const rise = 32 * (1 - ease(step(ms, 0, 1120)));
  if (layer.name === "horizon") {
    const dawn = smooth(step(ms, 0, 1150));
    return position(320, 190 + rise, 0.35 + 0.65 * dawn, 1.08 - 0.08 * ease(step(ms, 0, 1900)));
  }
  if (layer.name === "orbits") {
    const t = step(ms, 150, 1250);
    return position(320, 135 + rise, 0.9 * smooth(t), 0.72 + 0.28 * ease(t));
  }
  if (layer.name === "mark") return position(320, 136 + rise, 1);
  if (layer.name === "spark") {
    const t = step(ms, meteor.start, meteor.length);
    const k = ease(t);
    const x = meteor.x0 + (meteor.x1 - meteor.x0) * k;
    const y = meteor.y0 + (meteor.y1 - meteor.y0) * k;
    const angle = Math.atan2(meteor.y1 - meteor.y0, meteor.x1 - meteor.x0);
    const opacity = t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 0.8;
    return position(x, y + rise, opacity, 0.55 + 0.45 * smooth(Math.min(1, t * 2)), 1, angle);
  }
  const [x, y, start, size, spike] = glints[layer.index]!;
  if (layer.name === "light") {
    const bloom = smooth(step(ms, start, 200));
    const rest = 1 - 0.55 * smooth(step(ms, start + 200, 600));
    const pulse = 1 + 0.6 * Math.sin(Math.PI * step(ms, start, 760));
    return position(x, y + rise, bloom * rest, (size / 4) * pulse);
  }
  const flash = smooth(step(ms, start + 40, 160)) * (1 - smooth(step(ms, start + 220, 620)));
  return position(x, y + rise, 0.9 * flash, 0.3 + 0.9 * ease(step(ms, start + 40, 560)), 1, spike);
}
