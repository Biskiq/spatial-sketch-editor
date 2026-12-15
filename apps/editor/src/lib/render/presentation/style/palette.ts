/**
 * X1 · palette response for mark pigment.
 *
 * The palette belongs to presentation. It never rewrites a Finish, a material
 * descriptor or a texture: it chooses the pigment a mark lays over the shaded
 * surface. `literal` is the material's own colour; the two artistic responses
 * are continuous mixes, so no two neighbouring marks jump between palette
 * entries.
 */
import type { LinearRgb } from "../reproduction";
import type { StylePalette } from "./recipe";

/** A warm and a cool artistic temperature, as a pigment multiplier. */
const WARM: LinearRgb = [0.78, 0.46, 0.26];
const COOL: LinearRgb = [0.24, 0.34, 0.56];

/** Two limited inks: a deep prussian and a burnt sienna. */
const INK_BLUE: LinearRgb = [0.045, 0.075, 0.13];
const INK_RUST: LinearRgb = [0.22, 0.085, 0.045];

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

function mix(a: LinearRgb, b: LinearRgb, t: number): [number, number, number] {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

/**
 * `family` is the undirected mark direction expressed as `cos(2·angle)` in
 * `[-1, 1]`: neighbouring parallel strokes agree, and a perpendicular family is
 * the opposite sign. It is a continuous temperature coordinate, not a label.
 */
export function stylePigment(
  base: LinearRgb,
  family: number,
  density: number,
  palette: StylePalette,
): [number, number, number] {
  const safe: [number, number, number] = base.map((channel) =>
    Number.isFinite(channel) && channel > 0 ? channel : 0,
  ) as unknown as [number, number, number];
  const temperature = clamp01((family + 1) / 2);
  const ink = clamp01(density);
  if (palette === "literal") {
    // A literal pigment is the material colour under a flat wash: it darkens
    // with density instead of changing hue.
    const wash = 0.55 + 0.45 * ink;
    return [safe[0] * wash, safe[1] * wash, safe[2] * wash];
  }
  if (palette === "warm-cool") {
    // A pigment wash: the temperature carries the hue, the material's own
    // luminance survives through the multiply blend, and density controls how
    // far the wash departs from the untouched surface.
    const tint = mix(COOL, WARM, temperature);
    // A painted stroke carries more chroma than a wash: it must read as a
    // separate mark, not as a tint over the whole surface.
    const amount = 0.8 + 0.14 * ink;
    return mix([1, 1, 1], tint, amount);
  }
  // The dominant hatch family prints cool, the sparser cross family sepia.
  const inkColour = mix(INK_RUST, INK_BLUE, temperature);
  // A limited palette still reads the surface: the material contributes its
  // own luminance so two differently coloured objects keep distinct marks.
  const surface = (safe[0] + safe[1] + safe[2]) / 3;
  return mix(inkColour, safe, 0.05).map((value, index) =>
    Math.max(
      0,
      value * (0.55 + 0.45 * ink) + surface * 0.04 * (index === 0 ? 1 : 0.6),
    ),
  ) as unknown as [number, number, number];
}
