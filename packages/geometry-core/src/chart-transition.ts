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
import { chartBarycentric, polygonArea, type Chart2 } from './chart-geometry';
import { pairDisplacement, placementUnchanged } from './chart-placement';
import {
	chartDomainDefect,
	chartOrientation,
	degenerateChartTriangle,
	interiorOverlap,
	overlappingPairs,
	validBarycentric,
	type ChartDomainDefect,
} from './chart-validity';
/**
 * What happened to one owner role across a revision. Declared here so every
 * chart family (extrusion, revolution, Layout, import) shares one vocabulary.
 */
export type TransitionClass = 'isometry' | 'deformation' | 'birth' | 'death' | 'ambiguous';

export type ChartTriangle = readonly [Chart2, Chart2, Chart2];

export type ChartDomain = {
	readonly roleKey: string;
	/** Chart triangles; an empty list is a dormant role with zero covered area. */
	readonly chart: readonly ChartTriangle[];
	/** Evaluated world triangle per chart triangle, same vertex order. */
	readonly world: readonly (readonly [readonly number[], readonly number[], readonly number[]])[];
	/**
	 * Optional smooth corner normal field, aligned with `world`: one unit-ish
	 * normal per world vertex, or `[0,0,0]` where none is known. Lighting and
	 * hatching interpolate these by barycentrics; ink creases and silhouettes
	 * continue to use flat face normals, so tessellation stays uninked.
	 */
	readonly cornerNormals?: readonly (readonly [
		readonly number[],
		readonly number[],
		readonly number[],
	])[];
};

export type ChartSource = {
	readonly roleKey: string;
	/** Witnessed `p_old = p_new + shift`; null means no witness, so no map. */
	readonly shift: Chart2 | null;
	/** Oriented chart runs opposite the target's: refused, never reflected. */
	readonly reversed?: boolean;
};

export type WorldBounds = {
	readonly min: readonly [number, number, number];
	readonly max: readonly [number, number, number];
};

export type ChartTransitionPiece = {
	readonly roleKey: string;
	readonly sourceRoleKey: string | null;
	readonly class: TransitionClass;
	readonly oldArea: number;
	readonly newArea: number;
	readonly overlapArea: number;
	/** True only on a mapping piece with no conflicting coverage on either side. */
	readonly bijective: boolean;
	/** `toOld` may answer on this piece: an isometry or deformation. */
	readonly mapEligible: boolean;
	/** `toNew` may answer on this piece: map-eligible and bijective. */
	readonly inverseEligible: boolean;
	readonly reason: string;
	/** Worst relative metric difference over overlapping triangle pairs (NaN only on an ambiguous piece). */
	readonly worstMetricError: number;
	/** Worst relative distance between corresponding evaluated points (NaN when undefined). */
	readonly worstDisplacement: number;
	/**
	 * Correspondence survives *and* nothing physical changed: an isometry with
	 * no displacement and unchanged coverage. `mapEligible` alone only says
	 * which points survived; a rigid move or an equal-area domain change is
	 * map-eligible but not physically unchanged.
	 */
	readonly physicallyUnchanged: boolean;
	/** Evaluated world bounds of the old and new covered pieces; null when empty. */
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
};

export type ChartTransition = {
	/** Accepted content identities of the two revisions. */
	readonly from: string;
	readonly to: string;
	readonly pieces: readonly ChartTransitionPiece[];
	/** Roles with any piece that is not physically unchanged (moved, reshaped, born, retired or refused). */
	readonly touchedRoleKeys: readonly string[];
	/** Evaluated bounds of the touched pieces' old and new coverage (owner-local evaluation). */
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
	readonly toOld: (roleKey: string, point: Chart2) => { roleKey: string; point: Chart2 } | null;
	readonly toNew: (roleKey: string, point: Chart2) => { roleKey: string; point: Chart2 } | null;
};

export type ChartTransitionOptions = {
	readonly metricTolerance?: number;
	readonly previousIdentity?: string;
	readonly nextIdentity?: string;
};

/** Default relative tolerance on the first fundamental form for an isometry. */
export const METRIC_TOLERANCE = 1e-7;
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
	const metric = [dot(pu, pu), dot(pu, pv), dot(pv, pv)] as const;
	return metric.every(Number.isFinite) ? metric : null;
}

/** Relative metric difference; NaN when either metric is missing (never admitted). */
function metricError(
	left: readonly [number, number, number] | null,
	right: readonly [number, number, number] | null,
): number {
	if (left === null || right === null) return Number.NaN;
	const scale = Math.max(1, Math.abs(left[0]), Math.abs(left[2]));
	return Math.max(...left.map((value, index) => Math.abs(value - right[index]!))) / scale;
}

const shifted = (triangle: ChartTriangle, shift: Chart2): ChartTriangle => [
	[triangle[0][0] - shift[0], triangle[0][1] - shift[1]],
	[triangle[1][0] - shift[0], triangle[1][1] - shift[1]],
	[triangle[2][0] - shift[0], triangle[2][1] - shift[1]],
];

function area(chart: readonly ChartTriangle[]): number {
	return chart.reduce((total, triangle) => total + Math.abs(polygonArea(triangle)), 0);
}

function boundsOf(world: ChartDomain['world']): WorldBounds | null {
	if (world.length === 0) return null;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const triangle of world)
		for (const point of triangle)
			for (let axis = 0; axis < 3; axis += 1) {
				min[axis] = Math.min(min[axis]!, point[axis]!);
				max[axis] = Math.max(max[axis]!, point[axis]!);
			}
	return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
}

function unionBounds(boxes: readonly (WorldBounds | null)[]): WorldBounds | null {
	const present = boxes.filter((box): box is WorldBounds => box !== null);
	if (present.length === 0) return null;
	const pick = (side: 'min' | 'max', axis: number) =>
		(side === 'min' ? Math.min : Math.max)(...present.map((box) => box[side][axis]!));
	return {
		min: [pick('min', 0), pick('min', 1), pick('min', 2)],
		max: [pick('max', 0), pick('max', 1), pick('max', 2)],
	};
}

/** Index of the chart triangle containing `point` within the boundary band, or -1. */
export function locateChartTriangle(chart: readonly ChartTriangle[], point: Chart2): number {
	let best = -1;
	let bestSlack = -Infinity;
	for (let index = 0; index < chart.length; index += 1) {
		const [a, b, c] = chart[index]!;
		if (degenerateChartTriangle(chart[index]!)) continue;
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

export type RelationMeasure = {
	readonly area: number;
	readonly worst: number;
	readonly nonfinite: boolean;
	readonly displacement: number;
};

/**
 * Overlap area, worst metric error and worst displacement of `next` against
 * `previous` under the witnessed relation `p_old = p_new + shift`.
 */
export function measureRelation(
	next: ChartDomain,
	previous: ChartDomain,
	shift: Chart2,
): RelationMeasure {
	let total = 0;
	let worst = 0;
	let displacement = 0;
	let nonfinite = false;
	const metricsOld = previous.chart.map((triangle, index) =>
		triangleMetric(triangle, previous.world[index]!),
	);
	const metricsNew = next.chart.map((triangle, index) =>
		triangleMetric(triangle, next.world[index]!),
	);
	const shiftedOld = previous.chart.map((triangle) => shifted(triangle, shift));
	overlappingPairs(next.chart, shiftedOld, (i, j, pieceArea, piece) => {
		total += pieceArea;
		const error = metricError(metricsNew[i]!, metricsOld[j]!);
		if (!Number.isFinite(error)) nonfinite = true;
		else worst = Math.max(worst, error);
		const moved = pairDisplacement(
			next.chart[i]!,
			next.world[i]!,
			shiftedOld[j]!,
			previous.world[j]!,
			piece,
		);
		displacement = Number.isFinite(moved) ? Math.max(displacement, moved) : Number.NaN;
	});
	return { area: total, worst, nonfinite, displacement };
}

type Draft = {
	roleKey: string;
	sourceRoleKey: string | null;
	class: TransitionClass;
	oldArea: number;
	newArea: number;
	overlapArea: number;
	reason: string;
	worstMetricError: number;
	worstDisplacement: number;
	oldBounds: WorldBounds | null;
	newBounds: WorldBounds | null;
	shift: Chart2 | null;
};

const MAPPING = new Set<TransitionClass>(['isometry', 'deformation']);

/**
 * Transition between two revisions of owner-identified domains. `relations`
 * maps each next role to its witnessed sources; a role absent from it keeps
 * its own key with a zero shift when that key existed before, and is a birth
 * otherwise. Classification, `toOld` and `toNew` read one eligibility: a
 * piece maps only when it is an isometry or deformation, and no other piece
 * claims the same chart interior on either side.
 */
export function chartDomainTransition(
	previous: readonly ChartDomain[],
	next: readonly ChartDomain[],
	relations: ReadonlyMap<string, readonly ChartSource[]> = new Map(),
	options: ChartTransitionOptions = {},
): ChartTransition {
	const tolerance = options.metricTolerance ?? METRIC_TOLERANCE;
	const before = new Map(previous.map((domain) => [domain.roleKey, domain]));
	const after = new Map(next.map((domain) => [domain.roleKey, domain]));
	const defects = new Map<ChartDomain, ChartDomainDefect | null>();
	const defectOf = (domain: ChartDomain) => {
		if (!defects.has(domain)) defects.set(domain, chartDomainDefect(domain.chart, domain.world));
		return defects.get(domain)!;
	};
	const sourcesOf = (key: string): readonly ChartSource[] =>
		relations.get(key) ?? (before.has(key) ? [{ roleKey: key, shift: [0, 0] }] : []);
	const drafts: Draft[] = [];
	const consumed = new Map<string, string[]>();
	for (const domain of next) {
		const newArea = area(domain.chart);
		const newBounds = boundsOf(domain.world);
		const sources = sourcesOf(domain.roleKey).filter((source) => {
			const old = before.get(source.roleKey);
			return old !== undefined && old.chart.length > 0;
		});
		const blank = {
			oldBounds: null,
			newBounds,
			shift: null,
			worstMetricError: 0,
			worstDisplacement: 0,
			overlapArea: 0,
		};
		if (sources.length === 0) {
			drafts.push({
				...blank,
				roleKey: domain.roleKey,
				sourceRoleKey: null,
				class: newArea > 0 ? 'birth' : 'isometry',
				oldArea: 0,
				newArea,
				reason: newArea > 0 ? 'no covered predecessor' : 'dormant on both sides',
			});
			continue;
		}
		for (const source of sources) {
			const old = before.get(source.roleKey)!;
			consumed.set(source.roleKey, [...(consumed.get(source.roleKey) ?? []), domain.roleKey]);
			const base = {
				...blank,
				roleKey: domain.roleKey,
				sourceRoleKey: source.roleKey,
				oldArea: area(old.chart),
				newArea,
				oldBounds: boundsOf(old.world),
			};
			const newDefect = newArea > 0 ? defectOf(domain) : null;
			const oldDefect = defectOf(old);
			// Each domain is individually unfolded; across revisions the oriented
			// side must agree too. The relation is a chart translation, so the
			// winding normal is the chart orientation times the chart frame's
			// normal: a flipped chart orientation is a reversed side, while a
			// rigid world rotation keeps it.
			const newSign = chartOrientation(domain.chart);
			const oldSign = chartOrientation(old.chart);
			const refusal =
				source.reversed === true
					? 'reversed-orientation'
					: source.shift === null
						? 'no-chart-witness'
						: newDefect !== null
							? `successor-${newDefect}`
							: oldDefect !== null
								? `predecessor-${oldDefect}`
								: newSign !== 0 && oldSign !== 0 && newSign !== oldSign
									? 'reversed-orientation'
									: null;
			if (refusal !== null) {
				drafts.push({ ...base, class: 'ambiguous', reason: refusal });
				continue;
			}
			if (newArea <= 0) {
				drafts.push({ ...base, class: 'death', reason: 'successor dormant' });
				continue;
			}
			const measured = measureRelation(domain, old, source.shift!);
			const empty = !(measured.area > 0);
			drafts.push({
				...base,
				shift: source.shift,
				class: empty
					? 'birth'
					: measured.nonfinite
						? 'ambiguous'
						: measured.worst <= tolerance
							? 'isometry'
							: 'deformation',
				overlapArea: measured.area,
				reason: empty
					? 'disjoint after shift'
					: measured.nonfinite
						? 'nonfinite-metric'
						: 'witnessed chart relation',
				worstMetricError: measured.nonfinite ? Number.NaN : measured.worst,
				worstDisplacement: measured.displacement,
			});
		}
	}
	markConflicts(drafts, before, after);
	const pieces: ChartTransitionPiece[] = drafts.map(({ shift: _shift, ...draft }) => {
		const mapEligible = MAPPING.has(draft.class);
		const piece = { ...draft, mapEligible, inverseEligible: mapEligible, bijective: mapEligible };
		return { ...piece, physicallyUnchanged: placementUnchanged(piece) };
	});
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
			mapEligible: false,
			inverseEligible: false,
			reason: 'no successor',
			worstMetricError: 0,
			worstDisplacement: 0,
			physicallyUnchanged: false,
			oldBounds: boundsOf(domain.world),
			newBounds: null,
		});
	}

	const pieceOf = (target: string, source: string) =>
		pieces.find((piece) => piece.roleKey === target && piece.sourceRoleKey === source);
	const toOld = (roleKey: string, point: Chart2) => {
		const domain = after.get(roleKey);
		if (domain === undefined || locateChartTriangle(domain.chart, point) < 0) return null;
		const hits: { roleKey: string; point: Chart2 }[] = [];
		for (const source of sourcesOf(roleKey)) {
			const old = before.get(source.roleKey);
			if (old === undefined) continue;
			const target: Chart2 =
				source.shift === null ? point : [point[0] + source.shift[0], point[1] + source.shift[1]];
			if (locateChartTriangle(old.chart, target) < 0) continue;
			// Any non-mapping piece covering the point makes it ambiguous.
			if (source.shift === null || pieceOf(roleKey, source.roleKey)?.mapEligible !== true)
				return null;
			hits.push({ roleKey: source.roleKey, point: target });
		}
		return hits.length === 1 ? hits[0]! : null;
	};
	const toNew = (roleKey: string, point: Chart2) => {
		const old = before.get(roleKey);
		if (old === undefined || locateChartTriangle(old.chart, point) < 0) return null;
		const hits: { roleKey: string; point: Chart2 }[] = [];
		for (const target of consumed.get(roleKey) ?? []) {
			const piece = pieceOf(target, roleKey);
			const source = sourcesOf(target).find((candidate) => candidate.roleKey === roleKey)!;
			if (source.shift === null) continue;
			const mapped: Chart2 = [point[0] - source.shift[0], point[1] - source.shift[1]];
			if (locateChartTriangle(after.get(target)!.chart, mapped) < 0) continue;
			if (piece?.inverseEligible !== true) return null;
			const back = toOld(target, mapped);
			if (back === null || back.roleKey !== roleKey) return null;
			hits.push({ roleKey: target, point: mapped });
		}
		return hits.length === 1 ? hits[0]! : null;
	};
	const touchedPieces = pieces.filter((piece) => !piece.physicallyUnchanged);
	const touched = [
		...new Set(
			touchedPieces.flatMap((piece) => [piece.roleKey, piece.sourceRoleKey ?? piece.roleKey]),
		),
	].sort();
	return {
		from: options.previousIdentity ?? '',
		to: options.nextIdentity ?? '',
		pieces,
		touchedRoleKeys: touched,
		oldBounds: unionBounds(touchedPieces.map((piece) => piece.oldBounds)),
		newBounds: unionBounds(touchedPieces.map((piece) => piece.newBounds)),
		toOld,
		toNew,
	};
}

/**
 * Two sources claiming the same target interior, or two successors claiming
 * the same source interior, are conflicting coverage: every such piece becomes
 * ambiguous. A seam shared only along a boundary is compatible.
 */
function markConflicts(
	drafts: Draft[],
	before: ReadonlyMap<string, ChartDomain>,
	after: ReadonlyMap<string, ChartDomain>,
): void {
	const mapping = drafts.filter((draft) => MAPPING.has(draft.class));
	const conflict = (left: Draft, right: Draft, reason: string) => {
		for (const draft of [left, right]) {
			draft.class = 'ambiguous';
			draft.reason = reason;
		}
	};
	for (let i = 0; i < mapping.length; i += 1) {
		for (let j = i + 1; j < mapping.length; j += 1) {
			const left = mapping[i]!;
			const right = mapping[j]!;
			if (left.roleKey === right.roleKey) {
				// Both sources, expressed in the target chart, cover the same interior.
				const a = before.get(left.sourceRoleKey!)!.chart.map((t) => shifted(t, left.shift!));
				const b = before.get(right.sourceRoleKey!)!.chart.map((t) => shifted(t, right.shift!));
				if (interiorOverlap(a, b) > 0) conflict(left, right, 'conflicting-sources');
			} else if (left.sourceRoleKey === right.sourceRoleKey) {
				// Both successors, expressed in the source chart, claim the same interior.
				const back = (draft: Draft) =>
					after
						.get(draft.roleKey)!
						.chart.map((t) => shifted(t, [-draft.shift![0], -draft.shift![1]]));
				if (interiorOverlap(back(left), back(right)) > 0)
					conflict(left, right, 'conflicting-successors');
			}
		}
	}
}

export type ChartDomainPoint = {
	readonly roleKey: string;
	readonly intrinsic: Chart2;
	readonly position: readonly [number, number, number];
	/** Unit normal at the evaluated point: the smooth corner field when supplied, otherwise the triangle winding normal. */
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
	if (chart === undefined || world === undefined || !validBarycentric(barycentric)) return null;
	const [wa, wb, wc] = barycentric;
	const mix = (a: readonly number[], b: readonly number[], c: readonly number[], axis: number) =>
		wa * a[axis]! + wb * b[axis]! + wc * c[axis]!;
	const intrinsic: Chart2 = [mix(...chart, 0), mix(...chart, 1)];
	const position = [0, 1, 2].map((axis) => mix(...world, axis)) as unknown as readonly [
		number,
		number,
		number,
	];
	const [a, b, c] = chart;
	const du1 = b[0] - a[0];
	const dv1 = b[1] - a[1];
	const du2 = c[0] - a[0];
	const dv2 = c[1] - a[1];
	const det = du1 * dv2 - du2 * dv1;
	if (!(Math.abs(det) > 1e-300)) return null;
	const e1 = [0, 1, 2].map((axis) => world[1][axis]! - world[0][axis]!);
	const e2 = [0, 1, 2].map((axis) => world[2][axis]! - world[0][axis]!);
	const dPda = e1.map(
		(value, axis) => (value * dv2 - e2[axis]! * dv1) / det,
	) as unknown as readonly [number, number, number];
	const dPdb = e2.map(
		(value, axis) => (value * du1 - e1[axis]! * du2) / det,
	) as unknown as readonly [number, number, number];
	const cross = [
		e1[1]! * e2[2]! - e1[2]! * e2[1]!,
		e1[2]! * e2[0]! - e1[0]! * e2[2]!,
		e1[0]! * e2[1]! - e1[1]! * e2[0]!,
	];
	const length = Math.sqrt(cross[0]! * cross[0]! + cross[1]! * cross[1]! + cross[2]! * cross[2]!);
	if (!(length > 0)) return null;
	const faceNormal = cross.map((value) => value / length) as unknown as readonly [
		number,
		number,
		number,
	];
	const corners = domain.cornerNormals?.[triangle];
	let normal = faceNormal;
	if (corners !== undefined) {
		const smooth = [0, 1, 2].map(
			(axis) =>
				wa * (corners[0][axis] ?? 0) + wb * (corners[1][axis] ?? 0) + wc * (corners[2][axis] ?? 0),
		);
		const smoothLength = Math.sqrt(
			smooth[0]! * smooth[0]! + smooth[1]! * smooth[1]! + smooth[2]! * smooth[2]!,
		);
		if (smoothLength > 1e-12 && Number.isFinite(smoothLength)) {
			normal = smooth.map((value) => value / smoothLength) as unknown as readonly [
				number,
				number,
				number,
			];
		}
	}
	return {
		roleKey: domain.roleKey,
		intrinsic,
		position,
		normal,
		dPda,
		dPdb,
		parity: det > 0 ? 1 : -1,
	};
}
