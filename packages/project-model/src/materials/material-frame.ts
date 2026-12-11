/**
 * C1 · 3D material frame binding and construction-aware frame resolution.
 *
 * A 3D craft Finish assignment may use the family's default stock frame,
 * align to an S1-qualified construction axis, or supply an explicit rigid
 * component-local frame. When `sharedStockId` is named, parts evaluate in a
 * shared world stock frame; otherwise they evaluate in component-local metres.
 *
 * Undefined or ambiguous construction orientations (such as an extrusion axis
 * without a reference roll or a missing/degenerate hint) are reported
 * explicitly rather than silently guessed, while still producing a finite,
 * invertible fallback basis so evaluation never produces NaNs.
 */
import { dedupeMaterialIssues, type MaterialIssue } from './issues';
import { MaterialReader, normalizeRotation, resultIssues } from './read';
import {
	SOLID_WOOD_ORIGIN_LIMIT_METERS,
	basisDeterminant,
	type SolidWoodStockFrame,
	type Vec3,
} from './solid-wood';

export const MATERIAL_FRAME_AXES = [
	'extrusion',
	'segment',
	'chainage',
	'height',
	'turning',
] as const;
export type MaterialFrameAxis = (typeof MATERIAL_FRAME_AXES)[number];

export type MaterialFrameBinding =
	| {
			readonly mode: 'family-default';
			readonly sharedStockId?: string;
	  }
	| {
			readonly mode: 'construction-axis';
			readonly axis: MaterialFrameAxis;
			/**
			 * For `axis: 'segment'`: the keyed outline segment whose direction is the
			 * fibre. Without it a multi-segment outline has no single segment axis.
			 */
			readonly segmentKey?: number;
			readonly rollRadians?: number;
			readonly offsetMeters?: Vec3;
			readonly sharedStockId?: string;
	  }
	| {
			readonly mode: 'rigid-local';
			readonly originMeters: Vec3;
			readonly rotation: Vec3;
			readonly sharedStockId?: string;
	  };

export type MaterialFrameReadResult =
	| { readonly success: true; readonly frame: MaterialFrameBinding }
	| { readonly success: false; readonly issues: readonly MaterialIssue[] };

export type ConstructionFrameHints = {
	readonly defined: readonly string[];
	readonly extrusionAxis?: Vec3;
	readonly referenceAxis?: Vec3;
	readonly segmentAxis?: Vec3;
	readonly chainageAxis?: Vec3;
	readonly heightAxis?: Vec3;
	readonly turningAxis?: Vec3;
	readonly turningOrigin?: Vec3;
	/**
	 * Construction datum in evaluation metres (for example a Wall chart's
	 * chainage-0 base point) that a construction-axis frame is anchored to, so
	 * the pith follows the construction rather than the coordinate origin.
	 */
	readonly originMeters?: Vec3;
};

export type MaterialFrameOrientationStatus = 'defined' | 'ambiguous-roll' | 'undefined-orientation';

export type ResolvedMaterialFrame = {
	readonly originMeters: Vec3;
	readonly radial: Vec3;
	readonly tangential: Vec3;
	readonly fibre: Vec3;
	/** Column-major 3x3 inverse of `[radial, tangential, fibre]` (maps metres → stock `(a, b, c)`). */
	readonly invBasis: readonly [
		number,
		number,
		number,
		number,
		number,
		number,
		number,
		number,
		number,
	];
	readonly fibreUnit: Vec3;
	readonly space: 'local' | 'world';
	readonly sharedStockId: string | null;
	readonly status: MaterialFrameOrientationStatus;
	readonly reason?: string;
	readonly fibreDefined: boolean;
	readonly rollDefined: boolean;
};

export function isDefaultMaterialFrame(binding: MaterialFrameBinding | undefined): boolean {
	return (
		binding === undefined ||
		(binding.mode === 'family-default' && binding.sharedStockId === undefined)
	);
}

function clean(value: number): number {
	return value === 0 ? 0 : value;
}

function readVec3Bounded(
	reader: MaterialReader,
	input: unknown,
	path: string,
	min: number,
	max: number,
): Vec3 | null {
	if (!Array.isArray(input) || input.length !== 3) {
		reader.problem(path, 'invalid-type', 'Use a three-number array.');
		return null;
	}
	const out: number[] = [];
	for (let i = 0; i < 3; i += 1) {
		const v = reader.number(input[i], `${path}[${i}]`);
		if (v === null) return null;
		if (v < min || v > max) {
			reader.problem(`${path}[${i}]`, 'out-of-range', `Use a value in [${min}, ${max}].`);
			return null;
		}
		out.push(clean(v));
	}
	return [out[0]!, out[1]!, out[2]!];
}

export function readMaterialFrameBinding(input: unknown, path = '$'): MaterialFrameReadResult {
	const reader = new MaterialReader();
	const record = reader.object(input, path);
	if (record === null) return { success: false, issues: resultIssues(reader) };
	const mode = record.mode;
	if (mode !== 'family-default' && mode !== 'construction-axis' && mode !== 'rigid-local') {
		reader.problem(
			`${path}.mode`,
			'unknown-key',
			'Use family-default, construction-axis or rigid-local.',
		);
		return { success: false, issues: dedupeMaterialIssues(reader.issues) };
	}

	let sharedStockId: string | undefined;
	if (record.sharedStockId !== undefined) {
		const id = reader.opaque(record.sharedStockId, `${path}.sharedStockId`);
		if (id !== null) sharedStockId = id;
	}

	if (mode === 'family-default') {
		reader.keys(record, path, ['mode', 'sharedStockId']);
		if (reader.issues.length > 0) return { success: false, issues: resultIssues(reader) };
		return {
			success: true,
			frame: {
				mode: 'family-default',
				...(sharedStockId === undefined ? {} : { sharedStockId }),
			},
		};
	}

	if (mode === 'construction-axis') {
		reader.keys(record, path, [
			'mode',
			'axis',
			'segmentKey',
			'rollRadians',
			'offsetMeters',
			'sharedStockId',
		]);
		const axisVal = reader.required(record, path, 'axis');
		const axis =
			axisVal === undefined
				? null
				: reader.tag<MaterialFrameAxis>(axisVal, `${path}.axis`, MATERIAL_FRAME_AXES);
		let rollRadians: number | undefined;
		if (record.rollRadians !== undefined) {
			const r = reader.number(record.rollRadians, `${path}.rollRadians`);
			if (r !== null) rollRadians = normalizeRotation(r);
		}
		let offsetMeters: Vec3 | undefined;
		if (record.offsetMeters !== undefined) {
			const offset = readVec3Bounded(
				reader,
				record.offsetMeters,
				`${path}.offsetMeters`,
				-SOLID_WOOD_ORIGIN_LIMIT_METERS,
				SOLID_WOOD_ORIGIN_LIMIT_METERS,
			);
			if (offset !== null) offsetMeters = offset;
		}
		let segmentKey: number | undefined;
		if (record.segmentKey !== undefined) {
			const k = reader.number(record.segmentKey, `${path}.segmentKey`);
			if (k !== null) {
				if (!Number.isSafeInteger(k) || k < 0) {
					reader.problem(`${path}.segmentKey`, 'out-of-range', 'Use a non-negative integer key.');
				} else if (axis !== 'segment') {
					reader.problem(
						`${path}.segmentKey`,
						'unknown-key',
						'segmentKey applies only to axis "segment".',
					);
				} else {
					segmentKey = k;
				}
			}
		}
		if (reader.issues.length > 0 || axis === null) {
			return { success: false, issues: resultIssues(reader) };
		}
		return {
			success: true,
			frame: {
				mode: 'construction-axis',
				axis,
				...(segmentKey === undefined ? {} : { segmentKey }),
				...(rollRadians === undefined ? {} : { rollRadians }),
				...(offsetMeters === undefined ? {} : { offsetMeters }),
				...(sharedStockId === undefined ? {} : { sharedStockId }),
			},
		};
	}

	reader.keys(record, path, ['mode', 'originMeters', 'rotation', 'sharedStockId']);
	const originRaw = reader.required(record, path, 'originMeters');
	const rotationRaw = reader.required(record, path, 'rotation');
	const originMeters =
		originRaw === undefined
			? null
			: readVec3Bounded(
					reader,
					originRaw,
					`${path}.originMeters`,
					-SOLID_WOOD_ORIGIN_LIMIT_METERS,
					SOLID_WOOD_ORIGIN_LIMIT_METERS,
				);
	const rawRot =
		rotationRaw === undefined
			? null
			: readVec3Bounded(reader, rotationRaw, `${path}.rotation`, -1e6, 1e6);
	if (reader.issues.length > 0 || originMeters === null || rawRot === null) {
		return { success: false, issues: resultIssues(reader) };
	}
	const rotation: Vec3 = [
		normalizeRotation(rawRot[0]),
		normalizeRotation(rawRot[1]),
		normalizeRotation(rawRot[2]),
	];
	return {
		success: true,
		frame: {
			mode: 'rigid-local',
			originMeters,
			rotation,
			...(sharedStockId === undefined ? {} : { sharedStockId }),
		},
	};
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v: Vec3): Vec3 | null {
	const len = Math.hypot(v[0], v[1], v[2]);
	if (!Number.isFinite(len) || len <= 1e-8) return null;
	return [v[0] / len, v[1] / len, v[2] / len];
}

function add(a: Vec3, b: Vec3): Vec3 {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scaleVec(v: Vec3, s: number): Vec3 {
	return [v[0] * s, v[1] * s, v[2] * s];
}

/** Extrinsic Z->Y->X rotation (= Three.js intrinsic `'XYZ'` Euler order: `Rx * Ry * Rz`). */
function rotateEulerXYZ(v: Vec3, rot: Vec3): Vec3 {
	const [rx, ry, rz] = rot;
	const cz = Math.cos(rz);
	const sz = Math.sin(rz);
	const x1 = v[0] * cz - v[1] * sz;
	const y1 = v[0] * sz + v[1] * cz;
	const z1 = v[2];

	const cy = Math.cos(ry);
	const sy = Math.sin(ry);
	const x2 = x1 * cy + z1 * sy;
	const y2 = y1;
	const z2 = -x1 * sy + z1 * cy;

	const cx = Math.cos(rx);
	const sx = Math.sin(rx);
	return [x2, y2 * cx - z2 * sx, y2 * sx + z2 * cx];
}

function invertBasis(
	r: Vec3,
	t: Vec3,
	f: Vec3,
): readonly [number, number, number, number, number, number, number, number, number] {
	const det = basisDeterminant(r, t, f);
	const invDet = Math.abs(det) > 1e-12 ? 1 / det : 1;
	// Columns of M are r, t, f. Row 0 of M^{-1} is (t × f)^T / det, etc.
	const c0 = cross(t, f);
	const c1 = cross(f, r);
	const c2 = cross(r, t);
	// Column-major storage for 3x3: col0=(m00,m10,m20), col1=(m01,m11,m21), col2=(m02,m12,m22).
	return [
		c0[0] * invDet,
		c1[0] * invDet,
		c2[0] * invDet,
		c0[1] * invDet,
		c1[1] * invDet,
		c2[1] * invDet,
		c0[2] * invDet,
		c1[2] * invDet,
		c2[2] * invDet,
	];
}

function finalizeFrame(
	originMeters: Vec3,
	radial: Vec3,
	tangential: Vec3,
	fibre: Vec3,
	space: 'local' | 'world',
	sharedStockId: string | null,
	status: MaterialFrameOrientationStatus,
	fibreDefined: boolean,
	rollDefined: boolean,
	reason?: string,
): ResolvedMaterialFrame {
	const fibreUnit = normalize(fibre) ?? [0, 1, 0];
	return {
		originMeters,
		radial,
		tangential,
		fibre,
		invBasis: invertBasis(radial, tangential, fibre),
		fibreUnit,
		space,
		sharedStockId,
		status,
		...(reason === undefined ? {} : { reason }),
		fibreDefined,
		rollDefined,
	};
}

function deterministicFallbackPerp(axis: Vec3): Vec3 {
	const candidate: Vec3 = Math.abs(axis[0]) < 0.85 ? [1, 0, 0] : [0, 0, 1];
	return normalize(cross(candidate, axis)) ?? [1, 0, 0];
}

function rotateAroundAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	const k = cross(axis, v);
	const d = dot(axis, v);
	return [
		v[0] * c + k[0] * s + axis[0] * d * (1 - c),
		v[1] * c + k[1] * s + axis[1] * d * (1 - c),
		v[2] * c + k[2] * s + axis[2] * d * (1 - c),
	];
}

function selectAxisFromHints(
	axis: MaterialFrameAxis,
	hints: ConstructionFrameHints | undefined,
): { readonly fibre: Vec3 | null; readonly ref: Vec3 | null; readonly rollFromHints: boolean } {
	if (hints === undefined) return { fibre: null, ref: null, rollFromHints: false };
	const defined = new Set(hints.defined);
	switch (axis) {
		case 'extrusion': {
			const f =
				defined.has('extrusion') && hints.extrusionAxis ? normalize(hints.extrusionAxis) : null;
			const r =
				defined.has('profile-plane') && hints.referenceAxis ? normalize(hints.referenceAxis) : null;
			return { fibre: f, ref: r, rollFromHints: r !== null };
		}
		case 'segment': {
			const f = defined.has('segment') && hints.segmentAxis ? normalize(hints.segmentAxis) : null;
			const r =
				defined.has('extrusion') && hints.extrusionAxis ? normalize(hints.extrusionAxis) : null;
			return { fibre: f, ref: r, rollFromHints: r !== null };
		}
		case 'chainage': {
			const f =
				defined.has('chainage') && hints.chainageAxis ? normalize(hints.chainageAxis) : null;
			const r = defined.has('height') && hints.heightAxis ? normalize(hints.heightAxis) : null;
			return { fibre: f, ref: r, rollFromHints: r !== null };
		}
		case 'height': {
			const f = defined.has('height') && hints.heightAxis ? normalize(hints.heightAxis) : null;
			const r =
				defined.has('chainage') && hints.chainageAxis ? normalize(hints.chainageAxis) : null;
			return { fibre: f, ref: r, rollFromHints: r !== null };
		}
		case 'turning': {
			const f = defined.has('turning') && hints.turningAxis ? normalize(hints.turningAxis) : null;
			const r = hints.referenceAxis ? normalize(hints.referenceAxis) : null;
			return { fibre: f, ref: r, rollFromHints: r !== null };
		}
	}
}

/**
 * Resolve the effective 3D stock frame from the recipe's stock frame, the
 * assignment's material-frame binding, and optional S1 construction hints.
 */
export function resolveMaterialFrame(
	stockFrame: SolidWoodStockFrame,
	binding: MaterialFrameBinding | undefined,
	hints?: ConstructionFrameHints,
): ResolvedMaterialFrame {
	const sharedStockId = binding?.sharedStockId ?? null;
	const space: 'local' | 'world' = sharedStockId !== null ? 'world' : 'local';

	if (binding === undefined || binding.mode === 'family-default') {
		return finalizeFrame(
			stockFrame.originMeters,
			stockFrame.radial,
			stockFrame.tangential,
			stockFrame.fibre,
			space,
			sharedStockId,
			'defined',
			true,
			true,
		);
	}

	if (binding.mode === 'rigid-local') {
		const radial = rotateEulerXYZ(stockFrame.radial, binding.rotation);
		const tangential = rotateEulerXYZ(stockFrame.tangential, binding.rotation);
		const fibre = rotateEulerXYZ(stockFrame.fibre, binding.rotation);
		const originMeters = add(
			binding.originMeters,
			rotateEulerXYZ(stockFrame.originMeters, binding.rotation),
		);
		return finalizeFrame(
			originMeters,
			radial,
			tangential,
			fibre,
			space,
			sharedStockId,
			'defined',
			true,
			true,
		);
	}

	const picked = selectAxisFromHints(binding.axis, hints);
	if (picked.fibre === null) {
		return finalizeFrame(
			stockFrame.originMeters,
			stockFrame.radial,
			stockFrame.tangential,
			stockFrame.fibre,
			space,
			sharedStockId,
			'undefined-orientation',
			false,
			false,
			`Construction axis "${binding.axis}" is not defined on this surface.`,
		);
	}

	const fibreUnit = picked.fibre;
	const hasExplicitRoll = binding.rollRadians !== undefined;
	let refUnit: Vec3 | null = null;
	if (picked.ref !== null) {
		const projected = add(picked.ref, scaleVec(fibreUnit, -dot(picked.ref, fibreUnit)));
		const projLen = Math.hypot(projected[0], projected[1], projected[2]);
		if (Number.isFinite(projLen) && projLen > 1e-5) {
			refUnit = [projected[0] / projLen, projected[1] / projLen, projected[2] / projLen];
		}
	}
	const rollFromValidRef = refUnit !== null;
	const rollDefined = rollFromValidRef || hasExplicitRoll;
	let radialUnit = refUnit ?? deterministicFallbackPerp(fibreUnit);
	if (binding.rollRadians !== undefined && binding.rollRadians !== 0) {
		radialUnit =
			normalize(rotateAroundAxis(radialUnit, fibreUnit, binding.rollRadians)) ?? radialUnit;
	}
	const tangentialUnit =
		normalize(cross(fibreUnit, radialUnit)) ?? deterministicFallbackPerp(fibreUnit);

	const rLen = Math.hypot(stockFrame.radial[0], stockFrame.radial[1], stockFrame.radial[2]);
	const tLen = Math.hypot(
		stockFrame.tangential[0],
		stockFrame.tangential[1],
		stockFrame.tangential[2],
	);
	const fLen = Math.hypot(stockFrame.fibre[0], stockFrame.fibre[1], stockFrame.fibre[2]);

	const radial = scaleVec(radialUnit, rLen);
	const tangential = scaleVec(tangentialUnit, tLen);
	const fibre = scaleVec(fibreUnit, fLen);

	const datum = hints?.originMeters ?? [0, 0, 0];
	const offset = binding.offsetMeters ?? [0, 0, 0];
	const baseOrigin: Vec3 = [datum[0] + offset[0], datum[1] + offset[1], datum[2] + offset[2]];
	const originMeters: Vec3 = [
		baseOrigin[0] +
			radialUnit[0] * stockFrame.originMeters[0] +
			tangentialUnit[0] * stockFrame.originMeters[1] +
			fibreUnit[0] * stockFrame.originMeters[2],
		baseOrigin[1] +
			radialUnit[1] * stockFrame.originMeters[0] +
			tangentialUnit[1] * stockFrame.originMeters[1] +
			fibreUnit[1] * stockFrame.originMeters[2],
		baseOrigin[2] +
			radialUnit[2] * stockFrame.originMeters[0] +
			tangentialUnit[2] * stockFrame.originMeters[1] +
			fibreUnit[2] * stockFrame.originMeters[2],
	];

	const reason = rollDefined
		? undefined
		: picked.ref !== null && !rollFromValidRef
			? `Construction axis "${binding.axis}" reference is parallel to the fibre axis; provide rollRadians or a transverse reference.`
			: `Construction axis "${binding.axis}" has undetermined roll; provide rollRadians or a surface plane reference.`;

	return finalizeFrame(
		originMeters,
		radial,
		tangential,
		fibre,
		space,
		sharedStockId,
		rollDefined ? 'defined' : 'ambiguous-roll',
		true,
		rollDefined,
		reason,
	);
}
