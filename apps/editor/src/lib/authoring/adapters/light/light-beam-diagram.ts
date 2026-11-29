/**
 * The Beam row's true-angle diagram (Light & Sky rev 4 §3): a 240 × 64 view of
 * the cone from its apex, the full-brightness core filled, the soft edge
 * fading in nine bands, dashed outer edges and the full width as a label.
 * Angles above the track's 80° half-angle draw at 80°.
 */
import { BEAM_TRACK_HALF_DEGREES } from './light-card-controls';

const RADIUS = 50;
const APEX_X = 120;
const APEX_Y = 7;
const BANDS = 9;

type Point = readonly [number, number];

const round = (value: number): string => value.toFixed(1);

function at(degrees: number, radius = RADIUS): Point {
	const t = (degrees * Math.PI) / 180;
	return [APEX_X + radius * Math.sin(t), APEX_Y + radius * Math.cos(t)];
}

function sector(from: number, to: number): string {
	const [px, py] = at(from);
	const [qx, qy] = at(to);
	return `M${APEX_X},${APEX_Y}L${round(px)},${round(py)}A${RADIUS},${RADIUS} 0 0 0 ${round(qx)},${round(qy)}Z`;
}

function arc(from: number, to: number, radius: number): string {
	const [px, py] = at(from, radius);
	const [qx, qy] = at(to, radius);
	return `M${round(px)},${round(py)}A${radius},${radius} 0 0 0 ${round(qx)},${round(qy)}`;
}

export type BeamDiagram = {
	readonly apex: Point;
	readonly guide: string;
	readonly fall: readonly { readonly d: string; readonly opacity: number }[];
	readonly core: string | null;
	readonly outerArc: string;
	readonly coreArc: string | null;
	readonly coreLines: string | null;
	readonly edges: string;
	readonly angleArc: string | null;
	readonly label: { readonly x: number; readonly y: number; readonly text: string };
};

export function beamDiagram(halfDegrees: number, penumbra: number): BeamDiagram {
	const half = Math.min(halfDegrees, BEAM_TRACK_HALF_DEGREES);
	const soft = Math.min(1, Math.max(0, penumbra));
	const core = half * (1 - soft);
	const fall: { d: string; opacity: number }[] = [];
	if (half - core > 0.05) {
		for (let index = 0; index < BANDS; index += 1) {
			const from = core + ((half - core) * index) / BANDS;
			const to = core + ((half - core) * (index + 1)) / BANDS + 0.05;
			const t = (index + 0.5) / BANDS;
			const opacity = Number((0.5 * (1 - t * t * (3 - 2 * t)) + 0.05).toFixed(3));
			fall.push({ d: sector(-to, -from), opacity }, { d: sector(from, to), opacity });
		}
	}
	const [e1x, e1y] = at(-half, RADIUS + 5);
	const [e2x, e2y] = at(half, RADIUS + 5);
	const [c1x, c1y] = at(-core);
	const [c2x, c2y] = at(core);
	const [lx, ly] = at(0, RADIUS * 0.64);
	const hasCore = core > 0.05;
	return {
		apex: [APEX_X, APEX_Y],
		guide: arc(-BEAM_TRACK_HALF_DEGREES, BEAM_TRACK_HALF_DEGREES, RADIUS),
		fall,
		core: hasCore ? sector(-core, core) : null,
		outerArc: arc(-half, half, RADIUS),
		coreArc: hasCore ? arc(-core, core, RADIUS) : null,
		coreLines:
			soft > 0.005 && hasCore
				? `M${APEX_X},${APEX_Y}L${round(c1x)},${round(c1y)}M${APEX_X},${APEX_Y}L${round(c2x)},${round(c2y)}`
				: null,
		edges: `M${APEX_X},${APEX_Y}L${round(e1x)},${round(e1y)}M${APEX_X},${APEX_Y}L${round(e2x)},${round(e2y)}`,
		angleArc: half >= 3 ? arc(-half, half, 15) : null,
		label: {
			x: Number(round(lx)),
			y: Number(round(ly + 3.5)),
			text: `${Math.round(2 * halfDegrees)}°`,
		},
	};
}
