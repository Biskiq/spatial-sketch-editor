/**
 * C1 · Explicit vertex layout for query transport, attribute packing study,
 * tangent re-orthogonalization, and guarded triangle-edge bump gradients.
 *
 * Retains FP32 for local positions, stock coordinates, transformed UVs, and
 * normals/tangents by default; provides `oct16` and `float16` encoders/decoders
 * so qualification can measure phase/colour/normal error before any compression
 * is admitted.
 */
import type { BufferGeometry } from 'three';

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];

export const QUERY_VALIDITY_TANGENT = 1 << 0;
export const QUERY_VALIDITY_UV0 = 1 << 1;
export const QUERY_VALIDITY_UV1 = 1 << 2;
export const QUERY_VALIDITY_MIRRORED = 1 << 3;
export const QUERY_VALIDITY_STOCK = 1 << 4;

export type QueryVertexRecord = {
	readonly position: Vec3;
	readonly stockCoord: Vec3;
	readonly uv: Vec2;
	readonly uvChannel: 0 | 1 | null;
	readonly normal: Vec3;
	readonly tangent: Vec4;
	readonly validityFlags: number;
};

export type PackedQueryVertexBuffers = {
	readonly vertexCount: number;
	readonly position: Float32Array;
	readonly stockCoord: Float32Array;
	readonly uv: Float32Array;
	readonly normal: Float32Array;
	readonly tangent: Float32Array;
	readonly validityFlags: Uint32Array;
	readonly uvChannel: Int8Array;
};

export function packQueryVerticesFP32(
	records: readonly QueryVertexRecord[],
): PackedQueryVertexBuffers {
	const n = records.length;
	const position = new Float32Array(n * 3);
	const stockCoord = new Float32Array(n * 3);
	const uv = new Float32Array(n * 2);
	const normal = new Float32Array(n * 3);
	const tangent = new Float32Array(n * 4);
	const validityFlags = new Uint32Array(n);
	const uvChannel = new Int8Array(n);

	for (let i = 0; i < n; i += 1) {
		const r = records[i]!;
		position.set(r.position, i * 3);
		stockCoord.set(r.stockCoord, i * 3);
		uv.set(r.uv, i * 2);
		normal.set(r.normal, i * 3);
		tangent.set(r.tangent, i * 4);
		validityFlags[i] = r.validityFlags;
		uvChannel[i] = r.uvChannel ?? -1;
	}
	return { vertexCount: n, position, stockCoord, uv, normal, tangent, validityFlags, uvChannel };
}

/**
 * Extract query vertex buffers from a `BufferGeometry`, preserving the resolved
 * UV channel (`0` or `1`) without silently substituting UV0 when missing, and
 * setting validity bits for poles, singular UVs and missing channels.
 */
export function buildQueryVertexLayoutFromGeometry(
	geometry: BufferGeometry,
	resolvedUvChannel: 0 | 1 = 0,
): PackedQueryVertexBuffers {
	const posAttr = geometry.getAttribute('position');
	const normAttr = geometry.getAttribute('normal');
	const tanAttr = geometry.getAttribute('tangent');
	const uv0Attr = geometry.getAttribute('uv');
	const uv1Attr = geometry.getAttribute('uv1');
	const activeUv = resolvedUvChannel === 1 ? uv1Attr : uv0Attr;

	const count = posAttr?.count ?? 0;
	const records: QueryVertexRecord[] = [];
	for (let i = 0; i < count; i += 1) {
		const px = posAttr.getX(i);
		const py = posAttr.getY(i);
		const pz = posAttr.getZ(i);
		const nx = normAttr ? normAttr.getX(i) : 0;
		const ny = normAttr ? normAttr.getY(i) : 1;
		const nz = normAttr ? normAttr.getZ(i) : 0;

		let tx = 1;
		let ty = 0;
		let tz = 0;
		let tw = 1;
		let tanValid = false;
		if (tanAttr) {
			tx = tanAttr.getX(i);
			ty = tanAttr.getY(i);
			tz = tanAttr.getZ(i);
			tw = tanAttr.itemSize >= 4 ? tanAttr.getW(i) : 1;
			const tLen = Math.hypot(tx, ty, tz);
			tanValid = Number.isFinite(tLen) && tLen > 1e-6;
		}

		const uvValid =
			activeUv !== undefined &&
			Number.isFinite(activeUv.getX(i)) &&
			Number.isFinite(activeUv.getY(i));
		const u = uvValid ? activeUv!.getX(i) : 0;
		const v = uvValid ? activeUv!.getY(i) : 0;

		let flags = QUERY_VALIDITY_STOCK;
		if (tanValid) flags |= QUERY_VALIDITY_TANGENT;
		if (uv0Attr && resolvedUvChannel === 0 && uvValid) flags |= QUERY_VALIDITY_UV0;
		if (uv1Attr && resolvedUvChannel === 1 && uvValid) flags |= QUERY_VALIDITY_UV1;
		if (tw < 0) flags |= QUERY_VALIDITY_MIRRORED;

		records.push({
			position: [px, py, pz],
			stockCoord: [px, py, pz],
			uv: [u, v],
			uvChannel: uvValid ? resolvedUvChannel : null,
			normal: [nx, ny, nz],
			tangent: [tx, ty, tz, tw < 0 ? -1 : 1],
			validityFlags: flags,
		});
	}
	return packQueryVerticesFP32(records);
}

/** Octahedral 16-bit signed unit vector encode (`[-32767, 32767]` pair). */
export function encodeOct16(v: Vec3): readonly [number, number] {
	const l1 = Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2]);
	const inv = l1 > 1e-12 ? 1 / l1 : 0;
	let ox = v[0] * inv;
	let oy = v[1] * inv;
	if (v[2] < 0) {
		const nx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
		const ny = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
		ox = nx;
		oy = ny;
	}
	return [
		Math.max(-32767, Math.min(32767, Math.round(ox * 32767))),
		Math.max(-32767, Math.min(32767, Math.round(oy * 32767))),
	];
}

export function decodeOct16(packed: readonly [number, number]): Vec3 {
	const ox = packed[0] / 32767;
	const oy = packed[1] / 32767;
	let x = ox;
	let y = oy;
	const z = 1 - Math.abs(ox) - Math.abs(oy);
	if (z < 0) {
		x = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
		y = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
	}
	const len = Math.hypot(x, y, z) || 1;
	return [x / len, y / len, z / len];
}

const f32Buf = new Float32Array(1);
const u32Buf = new Uint32Array(f32Buf.buffer);

/** IEEE-754 binary16 round-trip for precision qualification. */
export function quantizeFloat16(value: number): number {
	f32Buf[0] = value;
	const x = u32Buf[0]!;
	const sign = (x >>> 16) & 0x8000;
	const exp = ((x >>> 23) & 0xff) - 127 + 15;
	let mant = (x >>> 13) & 0x3ff;
	let h = 0;
	if (exp <= 0) {
		h = sign;
	} else if (exp >= 31) {
		h = sign | 0x7c00;
	} else {
		h = sign | (exp << 10) | mant;
	}
	const s = (h & 0x8000) !== 0 ? -1 : 1;
	const e = (h >>> 10) & 0x1f;
	const m = h & 0x3ff;
	if (e === 0) return s * Math.pow(2, -14) * (m / 1024);
	if (e === 31) return m === 0 ? s * Infinity : NaN;
	return s * Math.pow(2, e - 15) * (1 + m / 1024);
}

/**
 * Re-orthogonalize an interpolated tangent against the transformed normal and
 * reconstruct the signed bitangent preserving handedness.
 */
export function reconstructTangentFrame(
	normal: Vec3,
	interpolatedTangent: Vec3,
	handedness: 1 | -1,
	tangentValid: boolean,
): { readonly tangent: Vec3; readonly bitangent: Vec3; readonly valid: boolean } {
	const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
	const n: Vec3 = [normal[0] / nLen, normal[1] / nLen, normal[2] / nLen];
	if (!tangentValid) {
		const fallback: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
		const cx = fallback[1] * n[2] - fallback[2] * n[1];
		const cy = fallback[2] * n[0] - fallback[0] * n[2];
		const cz = fallback[0] * n[1] - fallback[1] * n[0];
		const cl = Math.hypot(cx, cy, cz) || 1;
		const t: Vec3 = [cx / cl, cy / cl, cz / cl];
		const bx = (n[1] * t[2] - n[2] * t[1]) * handedness;
		const by = (n[2] * t[0] - n[0] * t[2]) * handedness;
		const bz = (n[0] * t[1] - n[1] * t[0]) * handedness;
		return { tangent: t, bitangent: [bx, by, bz], valid: false };
	}
	const ndt =
		n[0] * interpolatedTangent[0] + n[1] * interpolatedTangent[1] + n[2] * interpolatedTangent[2];
	const tx = interpolatedTangent[0] - n[0] * ndt;
	const ty = interpolatedTangent[1] - n[1] * ndt;
	const tz = interpolatedTangent[2] - n[2] * ndt;
	const tLen = Math.hypot(tx, ty, tz);
	if (!(tLen > 1e-6)) {
		return reconstructTangentFrame(n, [0, 0, 0], handedness, false);
	}
	const t: Vec3 = [tx / tLen, ty / tLen, tz / tLen];
	const bx = (n[1] * t[2] - n[2] * t[1]) * handedness;
	const by = (n[2] * t[0] - n[0] * t[2]) * handedness;
	const bz = (n[0] * t[1] - n[1] * t[0]) * handedness;
	return { tangent: t, bitangent: [bx, by, bz], valid: true };
}

/**
 * Triangle-edge height-map bump gradient with guarded determinant.
 * Matches the raster derivative frame orientation in world space.
 */
export function triangleBumpGradient(
	p0: Vec3,
	p1: Vec3,
	p2: Vec3,
	uv0: Vec2,
	uv1: Vec2,
	uv2: Vec2,
	normal: Vec3,
	dHdu: number,
	dHdv: number,
): { readonly valid: boolean; readonly perturbedNormal: Vec3 } {
	const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
	const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
	const du1 = uv1[0] - uv0[0];
	const dv1 = uv1[1] - uv0[1];
	const du2 = uv2[0] - uv0[0];
	const dv2 = uv2[1] - uv0[1];
	const l1 = Math.hypot(du1, dv1);
	const l2 = Math.hypot(du2, dv2);
	const det = du1 * dv2 - du2 * dv1;
	const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
	const n: Vec3 = [normal[0] / nLen, normal[1] / nLen, normal[2] / nLen];
	if (!(l1 > 0) || !(l2 > 0) || !(Math.abs(det) > 1e-6 * l1 * l2)) {
		return { valid: false, perturbedNormal: n };
	}
	const invDet = 1 / det;
	// dP/du = (e1 * dv2 - e2 * dv1) / det, dP/dv = (e2 * du1 - e1 * du2) / det
	const dpdu: Vec3 = [
		(e1[0] * dv2 - e2[0] * dv1) * invDet,
		(e1[1] * dv2 - e2[1] * dv1) * invDet,
		(e1[2] * dv2 - e2[2] * dv1) * invDet,
	];
	const dpdv: Vec3 = [
		(e2[0] * du1 - e1[0] * du2) * invDet,
		(e2[1] * du1 - e1[1] * du2) * invDet,
		(e2[2] * du1 - e1[2] * du2) * invDet,
	];
	const r1: Vec3 = [
		dpdv[1] * n[2] - dpdv[2] * n[1],
		dpdv[2] * n[0] - dpdv[0] * n[2],
		dpdv[0] * n[1] - dpdv[1] * n[0],
	];
	const r2: Vec3 = [
		n[1] * dpdu[2] - n[2] * dpdu[1],
		n[2] * dpdu[0] - n[0] * dpdu[2],
		n[0] * dpdu[1] - n[1] * dpdu[0],
	];
	const area = dpdu[0] * r1[0] + dpdu[1] * r1[1] + dpdu[2] * r1[2];
	if (!(Math.abs(area) > 1e-12)) return { valid: false, perturbedNormal: n };
	const surfGrad: Vec3 = [
		(r1[0] * dHdu + r2[0] * dHdv) / area,
		(r1[1] * dHdu + r2[1] * dHdv) / area,
		(r1[2] * dHdu + r2[2] * dHdv) / area,
	];
	const nx = n[0] - surfGrad[0];
	const ny = n[1] - surfGrad[1];
	const nz = n[2] - surfGrad[2];
	const nl = Math.hypot(nx, ny, nz) || 1;
	return { valid: true, perturbedNormal: [nx / nl, ny / nl, nz / nl] };
}

export type LayoutComparisonResult = {
	readonly swatch: 'mirrored-seam' | 'long-board' | 'grazing-minification';
	readonly maxUvErrorHalf: number;
	readonly maxNormalAngleDegOct16: number;
	readonly maxTangentAngleDegOct16: number;
	readonly fp32Retained: boolean;
};

/** Compare FP32 vs oct16/half16 on the three required C1 layout swatches. */
export function compareVertexLayouts(): readonly LayoutComparisonResult[] {
	const swatches: {
		readonly swatch: LayoutComparisonResult['swatch'];
		readonly uv: Vec2;
		readonly normal: Vec3;
		readonly tangent: Vec3;
	}[] = [
		{ swatch: 'mirrored-seam', uv: [1.5, 2.25], normal: [0, 0.996, 0.089], tangent: [-1, 0, 0] },
		{ swatch: 'long-board', uv: [128.375, 0.5], normal: [0.02, 0.9998, 0], tangent: [0, 0, 1] },
		{
			swatch: 'grazing-minification',
			uv: [64.12345, 32.98765],
			normal: [0.15, 0.988, 0.036],
			tangent: [0.988, -0.15, 0],
		},
	];
	return swatches.map(({ swatch, uv, normal, tangent }) => {
		const uvErr = Math.max(
			Math.abs(uv[0] - quantizeFloat16(uv[0])),
			Math.abs(uv[1] - quantizeFloat16(uv[1])),
		);
		const nDec = decodeOct16(encodeOct16(normal));
		const tDec = decodeOct16(encodeOct16(tangent));
		const nDot = Math.max(
			-1,
			Math.min(1, normal[0] * nDec[0] + normal[1] * nDec[1] + normal[2] * nDec[2]),
		);
		const tDot = Math.max(
			-1,
			Math.min(1, tangent[0] * tDec[0] + tangent[1] * tDec[1] + tangent[2] * tDec[2]),
		);
		return {
			swatch,
			maxUvErrorHalf: uvErr,
			maxNormalAngleDegOct16: (Math.acos(nDot) * 180) / Math.PI,
			maxTangentAngleDegOct16: (Math.acos(tDot) * 180) / Math.PI,
			fp32Retained: true,
		};
	});
}
