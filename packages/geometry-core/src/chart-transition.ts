/**
 * S1 · generic chart-domain transition for consumers whose identity and chart
 * relation come from an owner other than the Form kernel (Layout lineage,
 * imported pins).
 *
 * A domain is one persistent role's covered piece in its own intrinsic chart:
 * chart triangles plus the evaluated world triangle each one maps to. The owner
 * supplies the relation between revisions (which previous roles feed a role,
 * the witnessed chart shift `p_old = p_new + d`, or a known reversal). This
 * module only measures: overlap of the covered pieces, the metric on each
 * overlapping pair (isometry versus deformation), births, deaths and conflicts.
 * It never infers a relation from positions.
 */
import { ccw, chartBarycentric, clipConvex, polygonArea, type Chart2 } from './chart-geometry';
import type { TransitionClass } from './surface-transition';

export type ChartTriangle = readonly [Chart2, Chart2, Chart2];

export type ChartDomain = {
	readonly roleKey: string;
	/** Chart triangles; an empty list is a dormant role with zero covered area. */
	readonly chart: readonly ChartTriangle[];
	/** Evaluated world triangle per chart triangle, same vertex order. */
	readonly world: readonly (readonly [readonly number[], readonly number[], readonly number[]])[];
};

export type ChartSource = {
	readonly roleKey: string;
	/** Witnessed `p_old = p_new + shift`; null means no witness, so no map. */
	readonly shift: Chart2 | null;
	/** Oriented chart runs opposite the target's: refused, never reflected. */
	readonly reversed?: boolean;
};

export type ChartTransitionPiece = {
	readonly roleKey: string;
	readonly sourceRoleKey: string | null;
	readonly class: TransitionClass;
	readonly oldArea: number;
	readonly newArea: number;
	readonly overlapArea: number;
	readonly bijective: boolean;
	readonly reason: string;
	/** Worst relative metric difference over overlapping triangle pairs. */
	readonly worstMetricError: number;
};

export type ChartTransition = {
	readonly pieces: readonly ChartTransitionPiece[];
	readonly touchedRoleKeys: readonly string[];
	readonly toOld: (roleKey: string, point: Chart2) => { roleKey: string; point: Chart2 } | null;
	readonly toNew: (roleKey: string, point: Chart2) => { roleKey: string; point: Chart2 } | null;
};

const METRIC_TOLERANCE = 1e-7;
const CONTAIN = 1e-9;

/** First fundamental form `[E, F, G]` of the affine chart→world map of one triangle. */
export function triangleMetric(
	chart: ChartTriangle,
	world: readonly (readonly number[])[],
): readonly [number, number, number] | null {
	const [a, b, c] = chart;
	const du1 = b[0] - a[0];
	const dv1 = b[1] - a[1];
	const du2 = c[0] - a[0];
	const dv2 = c[1] - a[1];
	const det = du1 * dv2 - du2 * dv1;
	if (!(Math.abs(det) > 1e-300)) return null;
	const pu: number[] = [];
	const pv: number[] = [];
	for (let axis = 0; axis < 3; axis += 1) {
		const e1 = world[1]![axis]! - world[0]![axis]!;
		const e2 = world[2]![axis]! - world[0]![axis]!;
		pu.push((e1 * dv2 - e2 * dv1) / det);
		pv.push((e2 * du1 - e1 * du2) / det);
	}
	const dot = (x: number[], y: number[]) => x[0]! * y[0]! + x[1]! * y[1]! + x[2]! * y[2]!;
	return [dot(pu, pu), dot(pu, pv), dot(pv, pv)];
}

function metricError(
	left: readonly [number, number, number] | null,
	right: readonly [number, number, number] | null,
): number {
	if (left === null || right === null) return Infinity;
	const scale = Math.max(1, Math.abs(left[0]), Math.abs(left[2]));
	return Math.max(...left.map((value, index) => Math.abs(value - right[index]!))) / scale;
}

const shifted = (triangle: ChartTriangle, shift: Chart2): ChartTriangle =>
	triangle.map(([u, v]) => [u - shift[0], v - shift[1]] as Chart2) as unknown as ChartTriangle;

function area(chart: readonly ChartTriangle[]): number {
	return chart.reduce((total, triangle) => total + Math.abs(polygonArea(triangle)), 0);
}

/** Index of the chart triangle containing `point` within the boundary band, or -1. */
export function locateChartTriangle(chart: readonly ChartTriangle[], point: Chart2): number {
	let best = -1;
	let bestSlack = -Infinity;
	for (let index = 0; index < chart.length; index += 1) {
		const [a, b, c] = chart[index]!;
		const weights = chartBarycentric(point, a, b, c);
		if (weights === null) continue;
		const slack = Math.min(...weights);
		if (slack > bestSlack) {
			bestSlack = slack;
			best = index;
		}
	}
	return bestSlack >= -CONTAIN ? best : -1;
}

type Overlap = { area: number; worst: number };

function overlap(next: ChartDomain, previous: ChartDomain, shift: Chart2): Overlap {
	let total = 0;
	let worst = 0;
	const metricsOld = previous.chart.map((triangle, index) =>
		triangleMetric(triangle, previous.world[index]!),
	);
	const shiftedOld = previous.chart.map((triangle) => ccw(shifted(triangle, shift)));
	for (let i = 0; i < next.chart.length; i += 1) {
		const subject = ccw(next.chart[i]!);
		const metric = triangleMetric(next.chart[i]!, next.world[i]!);
		for (let j = 0; j < shiftedOld.length; j += 1) {
			const piece = clipConvex(subject, shiftedOld[j]!);
			if (piece.length < 3) continue;
			const pieceArea = polygonArea(piece);
			if (!(pieceArea > 1e-18)) continue;
			total += pieceArea;
			worst = Math.max(worst, metricError(metric, metricsOld[j]!));
		}
	}
	return { area: total, worst };
}

/**
 * Transition between two revisions of owner-identified domains. `relations`
 * maps each next role to its witnessed sources; a role absent from it keeps
 * its own key with a zero shift when that key existed before, and is a birth
 * otherwise.
 */
export function chartDomainTransition(
	previous: readonly ChartDomain[],
	next: readonly ChartDomain[],
	relations: ReadonlyMap<string, readonly ChartSource[]> = new Map(),
	options: { readonly metricTolerance?: number } = {},
): ChartTransition {
	const tolerance = options.metricTolerance ?? METRIC_TOLERANCE;
	const before = new Map(previous.map((domain) => [domain.roleKey, domain]));
	const after = new Map(next.map((domain) => [domain.roleKey, domain]));
	const sourcesOf = (key: string): readonly ChartSource[] =>
		relations.get(key) ?? (before.has(key) ? [{ roleKey: key, shift: [0, 0] }] : []);
	const pieces: ChartTransitionPiece[] = [];
	const consumed = new Map<string, string[]>();
	for (const domain of next) {
		const newArea = area(domain.chart);
		const sources = sourcesOf(domain.roleKey).filter((source) => {
			const old = before.get(source.roleKey);
			return old !== undefined && old.chart.length > 0;
		});
		if (sources.length === 0) {
			pieces.push({
				roleKey: domain.roleKey,
				sourceRoleKey: null,
				class: newArea > 0 ? 'birth' : 'isometry',
				oldArea: 0,
				newArea,
				overlapArea: 0,
				bijective: false,
				reason: newArea > 0 ? 'no covered predecessor' : 'dormant on both sides',
				worstMetricError: 0,
			});
			continue;
		}
		for (const source of sources) {
			const old = before.get(source.roleKey)!;
			consumed.set(source.roleKey, [...(consumed.get(source.roleKey) ?? []), domain.roleKey]);
			const base = {
				roleKey: domain.roleKey,
				sourceRoleKey: source.roleKey,
				oldArea: area(old.chart),
				newArea,
			};
			if (source.reversed === true || source.shift === null) {
				pieces.push({
					...base,
					class: 'ambiguous',
					overlapArea: 0,
					bijective: false,
					reason: source.reversed === true ? 'reversed-orientation' : 'no-chart-witness',
					worstMetricError: 0,
				});
				continue;
			}
			if (newArea <= 0) {
				pieces.push({
					...base,
					class: 'death',
					overlapArea: 0,
					bijective: false,
					reason: 'successor dormant',
					worstMetricError: 0,
				});
				continue;
			}
			const measured = overlap(domain, old, source.shift);
			pieces.push({
				...base,
				class:
					measured.area <= 0
						? 'birth'
						: measured.worst <= tolerance
							? 'isometry'
							: 'deformation',
				overlapArea: measured.area,
				bijective: measured.area > 0,
				reason: measured.area <= 0 ? 'disjoint after shift' : 'witnessed chart relation',
				worstMetricError: measured.worst,
			});
		}
	}
	for (const domain of previous) {
		if (consumed.has(domain.roleKey) || after.has(domain.roleKey)) continue;
		pieces.push({
			roleKey: domain.roleKey,
			sourceRoleKey: domain.roleKey,
			class: 'death',
			oldArea: area(domain.chart),
			newArea: 0,
			overlapArea: 0,
			bijective: false,
			reason: 'no successor',
			worstMetricError: 0,
		});
	}

	const mapping = (piece: ChartTransitionPiece) =>
		piece.class === 'isometry' || piece.class === 'deformation';
	const toOld = (roleKey: string, point: Chart2) => {
		const domain = after.get(roleKey);
		if (domain === undefined || locateChartTriangle(domain.chart, point) < 0) return null;
		const hits: { roleKey: string; point: Chart2 }[] = [];
		for (const source of sourcesOf(roleKey)) {
			const old = before.get(source.roleKey);
			if (old === undefined) continue;
			const target: Chart2 =
				source.shift === null
					? point
					: [point[0] + source.shift[0], point[1] + source.shift[1]];
			if (locateChartTriangle(old.chart, target) < 0) continue;
			// A reversed or unwitnessed source covering this point makes it ambiguous.
			if (source.reversed === true || source.shift === null) return null;
			hits.push({ roleKey: source.roleKey, point: target });
		}
		return hits.length === 1 ? hits[0]! : null;
	};
	const toNew = (roleKey: string, point: Chart2) => {
		const hits: { roleKey: string; point: Chart2 }[] = [];
		for (const target of consumed.get(roleKey) ?? []) {
			const source = sourcesOf(target).find((candidate) => candidate.roleKey === roleKey)!;
			if (source.shift === null || source.reversed === true) continue;
			const piece = pieces.find(
				(candidate) => candidate.roleKey === target && candidate.sourceRoleKey === roleKey,
			);
			if (piece === undefined || !mapping(piece)) continue;
			const mapped: Chart2 = [point[0] - source.shift[0], point[1] - source.shift[1]];
			if (locateChartTriangle(after.get(target)!.chart, mapped) < 0) continue;
			const back = toOld(target, mapped);
			if (back === null || back.roleKey !== roleKey) continue;
			hits.push({ roleKey: target, point: mapped });
		}
		return hits.length === 1 ? hits[0]! : null;
	};
	const touched = [
		...new Set(
			pieces
				.filter((piece) => piece.class !== 'isometry' || piece.overlapArea !== piece.newArea)
				.flatMap((piece) => [piece.roleKey, piece.sourceRoleKey ?? piece.roleKey]),
		),
	].sort();
	return { pieces, touchedRoleKeys: touched, toOld, toNew };
}

export type ChartDomainPoint = {
	readonly roleKey: string;
	readonly intrinsic: Chart2;
	readonly position: readonly [number, number, number];
	/** Unit normal of the evaluated triangle's own winding. */
	readonly normal: readonly [number, number, number];
	readonly dPda: readonly [number, number, number];
	readonly dPdb: readonly [number, number, number];
	/** +1 when the chart frame agrees with the triangle winding, −1 when mirrored. */
	readonly parity: 1 | -1;
};

/** Evaluate a domain triangle at barycentrics weighting its vertices in order. */
export function chartDomainPoint(
	domain: ChartDomain,
	triangle: number,
	barycentric: readonly [number, number, number],
): ChartDomainPoint | null {
	const chart = domain.chart[triangle];
	const world = domain.world[triangle];
	if (chart === undefined || world === undefined) return null;
	const [wa, wb, wc] = barycentric;
	const mix = (a: readonly number[], b: readonly number[], c: readonly number[], axis: number) =>
		wa * a[axis]! + wb * b[axis]! + wc * c[axis]!;
	const intrinsic: Chart2 = [mix(...chart, 0), mix(...chart, 1)];
	const position = [0, 1, 2].map((axis) => mix(...world, axis)) as unknown as readonly [number, number, number];
	const [a, b, c] = chart;
	const du1 = b[0] - a[0];
	const dv1 = b[1] - a[1];
	const du2 = c[0] - a[0];
	const dv2 = c[1] - a[1];
	const det = du1 * dv2 - du2 * dv1;
	if (!(Math.abs(det) > 1e-300)) return null;
	const e1 = [0, 1, 2].map((axis) => world[1][axis]! - world[0][axis]!);
	const e2 = [0, 1, 2].map((axis) => world[2][axis]! - world[0][axis]!);
	const dPda = e1.map((value, axis) => (value * dv2 - e2[axis]! * dv1) / det) as unknown as readonly [number, number, number];
	const dPdb = e2.map((value, axis) => (value * du1 - e1[axis]! * du2) / det) as unknown as readonly [number, number, number];
	const cross = [
		e1[1]! * e2[2]! - e1[2]! * e2[1]!,
		e1[2]! * e2[0]! - e1[0]! * e2[2]!,
		e1[0]! * e2[1]! - e1[1]! * e2[0]!,
	];
	const length = Math.sqrt(cross[0]! * cross[0]! + cross[1]! * cross[1]! + cross[2]! * cross[2]!);
	if (!(length > 0)) return null;
	return {
		roleKey: domain.roleKey,
		intrinsic,
		position,
		normal: cross.map((value) => value / length) as unknown as readonly [number, number, number],
		dPda,
		dPdb,
		parity: det > 0 ? 1 : -1,
	};
}
