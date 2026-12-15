/**
 * G3 navigation · browser accuracy and coverage witness.
 *
 * Uses the production table builder and production TSL table sampler on the
 * selected backend. Four closed solids are exercised:
 *
 * - slab (box): adaptive table against an independent triangle ray trace;
 * - stepped prism: adaptive table against the same independent trace;
 * - concave torus: adaptive table against the same independent trace;
 * - convex sphere: production worker table (analytic-sphere path), checked
 *   against closed-form sphere geometry and Snell/Fresnel, then sampled on the
 *   GPU through `createSolidNavigationMaterial` for coverage and field error.
 *
 * Independent reference values are computed here (Möller–Trumbore, Snell,
 * Fresnel, reflected TIR chain, smooth-branch tag) and do not call production
 * optics helpers.
 */
import {
	BoxGeometry,
	DataTexture,
	ExtrudeGeometry,
	FloatType,
	HalfFloatType,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	NearestFilter,
	NoColorSpace,
	NoToneMapping,
	OrthographicCamera,
	PlaneGeometry,
	RenderTarget,
	RGBAFormat,
	Scene,
	Shape,
	SphereGeometry,
	TorusGeometry,
	WebGPURenderer,
	type BufferGeometry,
} from 'three/webgpu';
import { float, floor, ivec2, int, select, texture, textureLoad, uv, vec4 } from 'three/tsl';
import {
	buildSolidExitTable,
	sampleSolidExitTable,
	SOLID_EXIT_TOLERANCE,
	type SolidExitCast,
	type SolidExitCastHit,
	type SolidExitTable,
	type SolidExitTriangle,
} from '../../../src/lib/render/optics/solid-exit-table';
import { createWorldOpticalQueries } from '../../../src/lib/render/optics/client';
import { solidMedium } from '../../../src/lib/render/optical/solid-medium';
import { createOpticalSolidMaterial } from '../../../src/lib/render/resources/optical-solid-material';
import {
	createSolidNavigationMaterial,
	createSolidNavigationTableTextures,
} from '../../../src/lib/render/resources/solid-navigation-material';

type V3 = readonly [number, number, number];
type Any = any;

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 | null => {
	const l = len(a);
	return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

function fresnel(cosI: number, n1: number, n2: number): number {
	const sinT2 = ((n1 / n2) ** 2) * (1 - cosI * cosI);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return 0.5 * (rs * rs + rp * rp);
}

function refractOut(d: V3, outward: V3, ior: number): V3 | null {
	const cosI = Math.max(0, Math.min(1, dot(d, outward)));
	const sinT2 = ior * ior * (1 - cosI * cosI);
	if (sinT2 >= 1) return null;
	const cosT = Math.sqrt(1 - sinT2);
	return norm(add(mul(d, ior), mul(outward, cosT - ior * cosI)));
}

type GeometryInfo = {
	readonly triangles: SolidExitTriangle[];
	readonly cast: SolidExitCast;
	readonly min: V3;
	readonly max: V3;
	readonly center: V3;
	readonly half: V3;
	readonly size: number;
	readonly eps: number;
	readonly branchOf: number[];
};

function geometryInfo(geometry: BufferGeometry): GeometryInfo | null {
	const source = geometry.index ? geometry.toNonIndexed() : geometry;
	const position = source.getAttribute('position');
	const normal = source.getAttribute('normal');
	if (!position || position.count < 3) return null;
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	const read = (i: number): V3 => {
		const p: V3 = [position.getX(i), position.getY(i), position.getZ(i)];
		for (let k = 0; k < 3; k += 1) {
			if (p[k]! < min[k]!) min[k] = p[k]!;
			if (p[k]! > max[k]!) max[k] = p[k]!;
		}
		return p;
	};
	const readNormal = (i: number, fallback: V3): V3 =>
		normal ? [normal.getX(i), normal.getY(i), normal.getZ(i)] : fallback;
	const triangles: SolidExitTriangle[] = [];
	for (let i = 0; i < position.count; i += 3) {
		const a = read(i);
		const b = read(i + 1);
		const c = read(i + 2);
		const cr = cross(sub(b, a), sub(c, a));
		const geom = norm(cr);
		if (!geom) continue;
		triangles.push({
			a,
			b,
			c,
			na: readNormal(i, geom),
			nb: readNormal(i + 1, geom),
			nc: readNormal(i + 2, geom),
		});
	}
	if (triangles.length === 0) return null;
	const center: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
	const half: V3 = [
		Math.max(1e-9, (max[0] - min[0]) / 2),
		Math.max(1e-9, (max[1] - min[1]) / 2),
		Math.max(1e-9, (max[2] - min[2]) / 2),
	];
	const size = len(sub(max, min));
	const eps = Math.max(1e-6, size * 1e-5);
	const cast: SolidExitCast = (origin, direction, maxDistance) => {
		const d = norm(direction);
		if (!d) return null;
		let best: SolidExitCastHit | null = null;
		let bestDistance = maxDistance;
		for (let ti = 0; ti < triangles.length; ti += 1) {
			const tri = triangles[ti]!;
			const e1 = sub(tri.b, tri.a);
			const e2 = sub(tri.c, tri.a);
			const pvec = cross(d, e2);
			const det = dot(e1, pvec);
			if (Math.abs(det) < 1e-12) continue;
			const inv = 1 / det;
			const tvec = sub(origin, tri.a);
			const u = dot(tvec, pvec) * inv;
			if (u < -1e-7 || u > 1 + 1e-7) continue;
			const qvec = cross(tvec, e1);
			const v = dot(d, qvec) * inv;
			if (v < -1e-7 || u + v > 1 + 1e-7) continue;
			const t = dot(e2, qvec) * inv;
			if (!(t > 1e-7) || t >= bestDistance) continue;
			const geom = norm(cross(e1, e2));
			if (!geom) continue;
			const raw = norm(add(add(mul(tri.na, 1 - u - v), mul(tri.nb, u)), mul(tri.nc, v))) ?? geom;
			const shading = dot(raw, geom) < 0 ? mul(raw, -1) : raw;
			const point = add(origin, mul(d, t));
			best = { distance: t, point, geometricNormal: geom, shadingNormal: shading, triangle: ti };
			bestDistance = t;
		}
		return best;
	};
	// Same deterministic smooth-branch weld contract as the builder, computed
	// from the geometry independently for branch-correctness checks.
	const parent = Int32Array.from({ length: triangles.length }, (_, i) => i);
	const find = (x: number): number => {
		while (parent[x] !== x) {
			parent[x] = parent[parent[x]!]!;
			x = parent[x]!;
		}
		return x;
	};
	const union = (a: number, b: number) => {
		const ra = find(a);
		const rb = find(b);
		if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
	};
	const quantN = 2048;
	const qpos = Math.max(size * 1e-5, 1e-9);
	const qnorm = (v: V3) => {
		const u = norm(v) ?? ([0, 0, 1] as V3);
		return `${Math.round(u[0] * quantN)},${Math.round(u[1] * quantN)},${Math.round(u[2] * quantN)}`;
	};
	const keyOf = (p: V3, n: V3) =>
		`${Math.round(p[0] / qpos)},${Math.round(p[1] / qpos)},${Math.round(p[2] / qpos)}|${qnorm(n)}`;
	const seen = new Map<string, number>();
	for (let i = 0; i < triangles.length; i += 1) {
		const tri = triangles[i]!;
		for (const [p, n] of [
			[tri.a, tri.na],
			[tri.b, tri.nb],
			[tri.c, tri.nc],
		] as [V3, V3][]) {
			const key = keyOf(p, n);
			const existing = seen.get(key);
			if (existing === undefined) seen.set(key, i);
			else union(existing, i);
		}
	}
	const branchOf: number[] = [];
	const compressed = new Map<number, number>();
	for (let i = 0; i < triangles.length; i += 1) {
		const root = find(i);
		let id = compressed.get(root);
		if (id === undefined) {
			id = compressed.size;
			compressed.set(root, id);
		}
		branchOf.push(id);
	}
	if (!geometry.index) {
		// Nothing to dispose: `source` is the caller's non-indexed geometry.
	} else {
		source.dispose();
	}
	return {
		triangles,
		cast,
		min: [...min] as V3,
		max: [...max] as V3,
		center,
		half,
		size,
		eps,
		branchOf,
	};
}

function branchTag(sequence: readonly number[]): number {
	let h = 2166136261;
	for (const id of sequence) {
		h ^= (id + 1) | 0;
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0) % 16777215;
}

type ReferenceExit = {
	readonly valid: boolean;
	readonly offset: V3;
	readonly distance: number;
	readonly normal: V3;
	readonly direction: V3;
	readonly transmission: number;
	readonly tir: number;
	readonly branch: number;
};

const INVALID_REF: ReferenceExit = {
	valid: false,
	offset: [0, 0, 0],
	distance: 0,
	normal: [0, 0, 1],
	direction: [0, 0, 1],
	transmission: 0,
	tir: 0,
	branch: 0,
};

function referenceExit(
	point: V3,
	direction: V3,
	info: GeometryInfo,
	ior: number,
): ReferenceExit {
	const start = norm(direction);
	if (!start) return INVALID_REF;
	let d = start;
	let origin = add(point, mul(d, info.eps));
	let travelled = 0;
	const sequence: number[] = [];
	for (let bounce = 0; bounce <= 4; bounce += 1) {
		const hit = info.cast(origin, d, info.size * 4);
		if (!hit || !(hit.distance > 0)) return INVALID_REF;
		if (!(dot(hit.geometricNormal, d) > 0)) return INVALID_REF;
		travelled += hit.distance + info.eps;
		const raw = norm(hit.shadingNormal) ?? norm(hit.geometricNormal);
		if (!raw) return INVALID_REF;
		const outward = dot(raw, hit.geometricNormal) < 0 ? mul(raw, -1) : raw;
		const cosI = Math.max(0, Math.min(1, dot(d, outward)));
		const sinT2 = ior * ior * (1 - cosI * cosI);
		if (sinT2 >= 1) {
			if (bounce === 4) return INVALID_REF;
			const reflected = norm(sub(d, mul(outward, 2 * dot(d, outward))));
			if (!reflected) return INVALID_REF;
			d = reflected;
			origin = add(hit.point, mul(d, info.eps));
			continue;
		}
		const out = refractOut(d, outward, ior);
		if (!out) return INVALID_REF;
		sequence.push(info.branchOf[hit.triangle] ?? hit.triangle);
		return {
			valid: true,
			offset: sub(hit.point, point),
			distance: travelled,
			normal: outward,
			direction: out,
			transmission: 1 - fresnel(cosI, ior, 1),
			tir: bounce,
			branch: branchTag(sequence),
		};
	}
	return INVALID_REF;
}

type Query = { readonly point: V3; readonly normal: V3; readonly direction: V3 };

function surfaceQueries(info: GeometryInfo): Query[] {
	const out: Query[] = [];
	const triangles = info.triangles;
	const stride = Math.max(1, Math.floor(triangles.length / 24));
	const barys: [number, number, number][] = [
		[1 / 3, 1 / 3, 1 / 3],
		[0.6, 0.2, 0.2],
		[0.2, 0.6, 0.2],
		[0.2, 0.2, 0.6],
	];
	for (let ti = 0; ti < triangles.length; ti += stride) {
		const tri = triangles[ti]!;
		const geom = norm(cross(sub(tri.b, tri.a), sub(tri.c, tri.a)));
		if (!geom) continue;
		for (const [wa, wb, wc] of barys) {
			const point = add(add(mul(tri.a, wa), mul(tri.b, wb)), mul(tri.c, wc));
			const raw = norm(
				add(add(mul(tri.na, wa), mul(tri.nb, wb)), mul(tri.nc, wc)),
			);
			if (!raw) continue;
			const normal = dot(raw, geom) < 0 ? mul(raw, -1) : raw;
			const up: V3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
			const t = norm(cross(up, normal));
			if (!t) continue;
			const b = cross(normal, t);
			for (const [tilt, tangent, flip] of [
				[0, t, 1],
				[0.35, b, 1],
				[0.8, t, -1],
			] as [number, V3, number][]) {
				const dir = norm(
					add(mul(normal, -Math.cos(tilt)), mul(tangent, flip * Math.sin(tilt))),
				);
				if (!dir) continue;
				out.push({ point, normal, direction: dir });
			}
		}
	}
	return out;
}

function summarizeTable(
	label: string,
	table: SolidExitTable,
	info: GeometryInfo,
	ior: number,
	transmittance: number,
) {
	const queries = surfaceQueries(info);
	const diagonal = len(sub(info.max, info.min));
	const sigma = transmittance <= 0 ? 1e6 : transmittance >= 1 ? 0 : -Math.log(transmittance);
	let bothValid = 0;
	let referenceValid = 0;
	let falseRefusals = 0;
	let unexpectedValid = 0;
	let maxOffsetError = 0;
	let maxDistanceError = 0;
	let maxNormalAngle = 0;
	let minDirectionDot = 1;
	let maxTransmissionError = 0;
	let maxAttenuationError = 0;
	let branchMismatches = 0;
	for (const q of queries) {
		const ref = referenceExit(q.point, q.direction, info, ior);
		const sampled = sampleSolidExitTable(table, q.point, q.normal, q.direction);
		if (ref.valid) referenceValid += 1;
		if (ref.valid && !sampled.valid) falseRefusals += 1;
		if (!ref.valid && sampled.valid) unexpectedValid += 1;
		if (!ref.valid || !sampled.valid) continue;
		bothValid += 1;
		maxOffsetError = Math.max(
			maxOffsetError,
			len(sub(sampled.offset, ref.offset)) / diagonal,
		);
		maxDistanceError = Math.max(
			maxDistanceError,
			Math.abs(sampled.distance - ref.distance) / diagonal,
		);
		maxNormalAngle = Math.max(
			maxNormalAngle,
			1 - Math.min(1, dot(sampled.normal, ref.normal)),
		);
		minDirectionDot = Math.min(minDirectionDot, dot(sampled.direction, ref.direction));
		maxTransmissionError = Math.max(
			maxTransmissionError,
			Math.abs(sampled.transmission - ref.transmission),
		);
		maxAttenuationError = Math.max(
			maxAttenuationError,
			Math.abs(
				Math.exp(-sigma * sampled.distance) - Math.exp(-sigma * ref.distance),
			),
		);
		if (sampled.branch !== ref.branch) branchMismatches += 1;
	}
	const coverage = referenceValid > 0 ? bothValid / referenceValid : 0;
	const tolerance = SOLID_EXIT_TOLERANCE;
	const gates = {
		validSamplesBounded:
			maxOffsetError <= tolerance.offset &&
			maxDistanceError <= tolerance.distance &&
			minDirectionDot >= tolerance.directionDot &&
			maxTransmissionError <= tolerance.transmission,
		noUnexpectedValid: unexpectedValid === 0,
		branchCorrect: branchMismatches === 0,
		// Adaptive tables explicitly refuse under-resolved cells/intervals; the
		// witness requires at least one qualified sample and reports the exact
		// coverage and false-refusal counts rather than borrowing support.
		coveragePresent: bothValid > 0,
	};
	return {
		label,
		analytic: table.analytic?.kind ?? null,
		labels: table.labels,
		patchCount: table.patchCount,
		directionCount: table.directionCount,
		bytes: table.bytes,
		stats: table.stats,
		diagonal: +diagonal.toFixed(5),
		queries: queries.length,
		referenceValid,
		bothValid,
		falseRefusals,
		unexpectedValid,
		coverage: +coverage.toFixed(5),
		refusalRate: +(falseRefusals / Math.max(1, referenceValid)).toFixed(5),
		maxOffsetError: +maxOffsetError.toFixed(6),
		maxDistanceError: +maxDistanceError.toFixed(6),
		maxNormalDot: +(1 - maxNormalAngle).toFixed(6),
		minDirectionDot: +minDirectionDot.toFixed(6),
		maxTransmissionError: +maxTransmissionError.toFixed(6),
		maxAttenuationError: +maxAttenuationError.toFixed(6),
		branchMismatches,
		tolerance,
		gates,
		pass: Object.values(gates).every(Boolean),
	};
}

const medium = solidMedium({
	transmittance: [0.6, 0.6, 0.6],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
});

const RECIPE = {
	transmittance: medium.transmittance,
	distance: medium.distance,
	refraction: medium.refraction,
	roughness: 0,
};

function buildAdaptive(label: string, geometry: BufferGeometry) {
	const info = geometryInfo(geometry);
	if (!info) return { label, error: 'empty-geometry' };
	geometry.dispose();
	const started = performance.now();
	const table = buildSolidExitTable({
		mesh: `witness-${label}`,
		medium,
		materialIndices: [0],
		bounds: { min: info.min, max: info.max },
		triangles: info.triangles,
		cast: info.cast,
	});
	const buildMs = performance.now() - started;
	if (!table) return { label, error: 'table-refused', buildMs: +buildMs.toFixed(1) };
	return {
		...summarizeTable(label, table, info, 1.5, medium.transmittance[0]),
		buildMs: +buildMs.toFixed(1),
		info,
		table,
	};
}

function halfToFloat(h: number) {
	const s = h & 0x8000 ? -1 : 1;
	const e = (h >> 10) & 0x1f;
	const f = h & 0x3ff;
	if (e === 0) return s * 2 ** -14 * (f / 1024);
	if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
	return s * 2 ** (e - 15) * (1 + f / 1024);
}

async function readPass(
	renderer: WebGPURenderer,
	sampleTable: (entry: Any, normal: Any, direction: Any) => Any,
	pointNode: Any,
	directionNode: Any,
	count: number,
	pass: number,
): Promise<Float32Array> {
	const px = floor(uv().x.mul(count));
	const qi = ivec2(int(px), 0);
	const point = textureLoad(pointNode, qi, int(0)).xyz;
	const direction = textureLoad(directionNode, qi, int(0)).xyz;
	const normal = point.normalize();
	const result = sampleTable(point, normal, direction);
	let color: Any;
	if (pass === 0) {
		color = vec4(
			select(result.valid, float(1), float(0)),
			result.offset.x.div(4).add(0.5),
			result.offset.y.div(4).add(0.5),
			1,
		);
	} else if (pass === 1) {
		color = vec4(
			result.offset.z.div(4).add(0.5),
			result.distance.div(4),
			result.transmission,
			1,
		);
	} else if (pass === 2) {
		color = vec4(
			result.normal.x.mul(0.5).add(0.5),
			result.normal.y.mul(0.5).add(0.5),
			result.normal.z.mul(0.5).add(0.5),
			1,
		);
	} else {
		color = vec4(
			result.direction.x.mul(0.5).add(0.5),
			result.direction.y.mul(0.5).add(0.5),
			result.direction.z.mul(0.5).add(0.5),
			1,
		);
	}
	const material = new MeshBasicNodeMaterial();
	material.colorNode = color;
	const scene = new Scene();
	const mesh = new Mesh(new PlaneGeometry(2, 2), material);
	scene.add(mesh);
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
	camera.position.set(0, 0, 1);
	const target = new RenderTarget(count, 1, {
		type: HalfFloatType,
		colorSpace: LinearSRGBColorSpace,
	});
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
	const data = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, count, 1)) as
		| Uint16Array
		| Float32Array;
	renderer.setRenderTarget(null);
	const out = new Float32Array(count * 4);
	if (data instanceof Float32Array) out.set(data.subarray(0, out.length));
	else for (let i = 0; i < out.length; i += 1) out[i] = halfToFloat(data[i]!);
	target.dispose();
	mesh.geometry.dispose();
	material.dispose();
	return out;
}

function sphereQueries(radius: number, ior: number): { queries: Query[]; expectedValid: boolean[] } {
	const queries: Query[] = [];
	const expectedValid: boolean[] = [];
	const validCount = 528;
	const trappedCount = 48;
	const golden = Math.PI * (3 - Math.sqrt(5));
	const make = (n: V3, tilt: number, phase: number, trapped: boolean) => {
		const up: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
		const t = norm(cross(up, n));
		if (!t) return;
		const b = cross(n, t);
		const tangent = add(mul(t, Math.cos(phase)), mul(b, Math.sin(phase)));
		const d = norm(
			add(mul(n, -Math.cos(tilt)), mul(tangent, Math.sin(tilt))),
		);
		if (!d) return;
		const point = mul(n, radius);
		// At entry the ray is inside; the exit incidence angle equals the entry
		// tilt for a sphere, so tilts below asin(1/ior) always exit and a tilt
		// above it is trapped by TIR forever.
		const sinT2 = ior * ior * Math.sin(tilt) ** 2;
		queries.push({ point, normal: n, direction: d });
		expectedValid.push(!trapped && sinT2 < 1);
	};
	for (let i = 0; i < validCount; i += 1) {
		const y = 1 - (2 * (i + 0.5)) / validCount;
		const ring = Math.sqrt(Math.max(0, 1 - y * y));
		const phi = i * golden;
		const n: V3 = [Math.cos(phi) * ring, y, Math.sin(phi) * ring];
		const tiltDeg = [0, 20, 35][i % 3]!;
		make(n, (tiltDeg * Math.PI) / 180, i * 2.399963, false);
	}
	for (let i = 0; i < trappedCount; i += 1) {
		const y = 1 - (2 * (i + 0.5)) / trappedCount;
		const ring = Math.sqrt(Math.max(0, 1 - y * y));
		const phi = i * golden;
		const n: V3 = [Math.cos(phi) * ring, y, Math.sin(phi) * ring];
		make(n, (50 * Math.PI) / 180, i * 2.399963, true);
	}
	return { queries, expectedValid };
}

async function sphereWitness(backend: 'webgpu' | 'webgl2') {
	const radius = 0.75;
	const ior = 1.5;
	const group = new Mesh(new SphereGeometry(radius, 32, 24), createOpticalSolidMaterial(RECIPE));
	const queries = createWorldOpticalQueries(() => [group]);
	const install = await queries.accept();
	const admission =
		install.status === 'installed'
			? install.solids.find(([, solid]) => solid.status === 'qualified')?.[1]
			: undefined;
	if (!admission || admission.status !== 'qualified') {
		queries.dispose();
		return { label: 'sphere', pass: false, error: 'sphere-not-admitted', install };
	}
	const outcome = await queries.solidTable(
		admission.mesh,
		admission.medium,
		admission.materialIndices,
	);
	if (outcome.status !== 'ready') {
		queries.dispose();
		return {
			label: 'sphere',
			pass: false,
			error: `sphere-table-${outcome.status}`,
			reason: outcome.reason,
		};
	}
	const table = outcome.table;
	queries.dispose();

	const diagonal = 2 * radius * Math.sqrt(3);
	const { queries: queryList, expectedValid } = sphereQueries(radius, ior);
	// CPU mirror and independent analytic checks over the full sphere surface.
	const cpu = queryList.map((q) => sampleSolidExitTable(table, q.point, q.normal, q.direction));
	let cpuMaxOffset = 0;
	let cpuMaxDistance = 0;
	let cpuMinDirectionDot = 1;
	let cpuMaxTransmission = 0;
	let cpuValid = 0;
	let cpuTrappedRefused = 0;
	let expectedValidCount = 0;
	let expectedTrappedCount = 0;
	for (let i = 0; i < queryList.length; i += 1) {
		const q = queryList[i]!;
		const sampled = cpu[i]!;
		if (expectedValid[i]) expectedValidCount += 1;
		else expectedTrappedCount += 1;
		if (sampled.valid) cpuValid += 1;
		if (!expectedValid[i]) {
			if (!sampled.valid) cpuTrappedRefused += 1;
			continue;
		}
		if (!sampled.valid) continue;
		const d = norm(q.direction)!;
		const tHit = -2 * dot(q.point, d);
		const exitN = norm(add(q.point, mul(d, tHit)))!;
		const expectedOffset = sub(mul(exitN, radius), q.point);
		const expectedDirection = refractOut(d, exitN, ior)!;
		const cosI = Math.max(0, Math.min(1, dot(d, exitN)));
		cpuMaxOffset = Math.max(cpuMaxOffset, len(sub(sampled.offset, expectedOffset)) / diagonal);
		cpuMaxDistance = Math.max(cpuMaxDistance, Math.abs(sampled.distance - tHit) / diagonal);
		cpuMinDirectionDot = Math.min(cpuMinDirectionDot, dot(sampled.direction, expectedDirection));
		cpuMaxTransmission = Math.max(
			cpuMaxTransmission,
			Math.abs(sampled.transmission - (1 - fresnel(cosI, ior, 1))),
		);
	}

	// GPU analytic-sphere sample: render the production TSL sampler for the
	// same query set on a 576×1 half-float target (4 passes, RGB only).
	const count = queryList.length;
	const pointData = new Float32Array(count * 4);
	const directionData = new Float32Array(count * 4);
	for (let i = 0; i < count; i += 1) {
		const q = queryList[i]!;
		pointData.set([q.point[0], q.point[1], q.point[2], 1], i * 4);
		directionData.set([q.direction[0], q.direction[1], q.direction[2], 1], i * 4);
	}
	const pointTexture = new DataTexture(pointData, count, 1, RGBAFormat, FloatType);
	const directionTexture = new DataTexture(directionData, count, 1, RGBAFormat, FloatType);
	for (const dataTexture of [pointTexture, directionTexture]) {
		dataTexture.minFilter = dataTexture.magFilter = NearestFilter;
		dataTexture.colorSpace = NoColorSpace;
		dataTexture.needsUpdate = true;
	}
	const canvas = document.createElement('canvas');
	canvas.width = 576;
	canvas.height = 1;
	const renderer = new WebGPURenderer({
		canvas,
		antialias: false,
		forceWebGL: backend === 'webgl2',
	});
	renderer.setPixelRatio(1);
	renderer.setSize(576, 1);
	await renderer.init();
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = LinearSRGBColorSpace;
	const textures = createSolidNavigationTableTextures(table);
	const original = new MeshBasicNodeMaterial();
	const navigation = createSolidNavigationMaterial({
		table,
		textures,
		medium,
		original,
	});
	const pNode = texture(pointTexture);
	const dNode = texture(directionTexture);
	const passes: Float32Array[] = [];
	for (let pass = 0; pass < 4; pass += 1) {
		passes.push(await readPass(renderer, navigation.sampleTable, pNode, dNode, count, pass));
	}
	// Decode GPU fields and compare with CPU mirror and independent bounds.
	let gpuValid = 0;
	let gpuTrappedRefused = 0;
	let gpuCpuMismatches = 0;
	let gpuMaxOffset = 0;
	let gpuMaxDistance = 0;
	let gpuMinDirectionDot = 1;
	let gpuMinNormalDot = 1;
	let gpuMaxTransmission = 0;
	for (let i = 0; i < count; i += 1) {
		const raw = i * 4;
		const valid = passes[0]![raw]! > 0.5;
		const offset: V3 = [
			(passes[0]![raw + 1]! - 0.5) * 4,
			(passes[0]![raw + 2]! - 0.5) * 4,
			(passes[1]![raw]! - 0.5) * 4,
		];
		const distance = passes[1]![raw + 1]! * 4;
		const transmission = passes[1]![raw + 2]!;
		const normal: V3 = [
			passes[2]![raw]! * 2 - 1,
			passes[2]![raw + 1]! * 2 - 1,
			passes[2]![raw + 2]! * 2 - 1,
		];
		const direction: V3 = [
			passes[3]![raw]! * 2 - 1,
			passes[3]![raw + 1]! * 2 - 1,
			passes[3]![raw + 2]! * 2 - 1,
		];
		const expected = cpu[i]!;
		if (valid) gpuValid += 1;
		if (!expectedValid[i]) {
			if (!valid) gpuTrappedRefused += 1;
			if (valid !== expected.valid) gpuCpuMismatches += 1;
			continue;
		}
		if (valid !== expected.valid) {
			gpuCpuMismatches += 1;
			continue;
		}
		if (!valid) continue;
		// GPU-vs-CPU mirror errors under half-float readback (0.006 field
		// quantization plus the stated direction/normal/transmission bounds).
		if (len(sub(offset, expected.offset)) / diagonal > 0.006) gpuCpuMismatches += 1;
		if (Math.abs(distance - expected.distance) / diagonal > 0.006) gpuCpuMismatches += 1;
		if (dot(normal, expected.normal) < SOLID_EXIT_TOLERANCE.normalDot)
			gpuCpuMismatches += 1;
		if (dot(direction, expected.direction) < SOLID_EXIT_TOLERANCE.directionDot)
			gpuCpuMismatches += 1;
		if (
			Math.abs(transmission - expected.transmission) > SOLID_EXIT_TOLERANCE.transmission
		)
			gpuCpuMismatches += 1;
		const q = queryList[i]!;
		const d = norm(q.direction)!;
		const tHit = -2 * dot(q.point, d);
		const exitN = norm(add(q.point, mul(d, tHit)))!;
		const expectedOffset = sub(mul(exitN, radius), q.point);
		const expectedDirection = refractOut(d, exitN, ior)!;
		const cosI = Math.max(0, Math.min(1, dot(d, exitN)));
		gpuMaxOffset = Math.max(gpuMaxOffset, len(sub(offset, expectedOffset)) / diagonal);
		gpuMaxDistance = Math.max(gpuMaxDistance, Math.abs(distance - tHit) / diagonal);
		gpuMinNormalDot = Math.min(gpuMinNormalDot, dot(normal, exitN));
		gpuMinDirectionDot = Math.min(gpuMinDirectionDot, dot(direction, expectedDirection));
		gpuMaxTransmission = Math.max(
			gpuMaxTransmission,
			Math.abs(transmission - (1 - fresnel(cosI, ior, 1))),
		);
	}
	const tolerance = SOLID_EXIT_TOLERANCE;
	const sphereGates = {
		analyticSphereTable:
			table.analytic?.kind === 'sphere' &&
			table.labels.includes('solid-navigation-analytic-sphere') &&
			table.labels.includes('solid-navigation-validated') &&
			table.bytes === 0 &&
			table.patchCount === 0,
		cpuCoverageFull: cpuValid === expectedValidCount,
		cpuTrappedRefused: cpuTrappedRefused === expectedTrappedCount,
		cpuBounded:
			cpuMaxOffset <= tolerance.offset &&
			cpuMaxDistance <= tolerance.distance &&
			cpuMinDirectionDot >= tolerance.directionDot &&
			cpuMaxTransmission <= tolerance.transmission,
		gpuCoverageFull: gpuValid === expectedValidCount,
		gpuTrappedRefused: gpuTrappedRefused === expectedTrappedCount,
		gpuMatchesCpu: gpuCpuMismatches === 0,
		gpuBounded:
			gpuMaxOffset <= tolerance.offset &&
			gpuMaxDistance <= tolerance.distance &&
			gpuMinNormalDot >= tolerance.normalDot &&
			gpuMinDirectionDot >= tolerance.directionDot &&
			gpuMaxTransmission <= tolerance.transmission,
	};
	const result = {
		label: 'sphere',
		analytic: table.analytic?.kind ?? null,
		labels: table.labels,
		patchCount: table.patchCount,
		bytes: table.bytes,
		queries: count,
		expectedValid: expectedValidCount,
		expectedTrapped: expectedTrappedCount,
		diagonal: +diagonal.toFixed(5),
		cpu: {
			valid: cpuValid,
			trappedRefused: cpuTrappedRefused,
			coverage: +(cpuValid / expectedValidCount).toFixed(5),
			maxOffsetError: +cpuMaxOffset.toFixed(6),
			maxDistanceError: +cpuMaxDistance.toFixed(6),
			minDirectionDot: +cpuMinDirectionDot.toFixed(6),
			maxTransmissionError: +cpuMaxTransmission.toFixed(6),
		},
		gpu: {
			valid: gpuValid,
			trappedRefused: gpuTrappedRefused,
			coverage: +(gpuValid / expectedValidCount).toFixed(5),
			cpuMismatches: gpuCpuMismatches,
			maxOffsetError: +gpuMaxOffset.toFixed(6),
			maxDistanceError: +gpuMaxDistance.toFixed(6),
			minNormalDot: +gpuMinNormalDot.toFixed(6),
			minDirectionDot: +gpuMinDirectionDot.toFixed(6),
			maxTransmissionError: +gpuMaxTransmission.toFixed(6),
		},
		tolerance,
		gates: sphereGates,
		pass: Object.values(sphereGates).every(Boolean),
	};
	navigation.dispose();
	textures.dispose();
	original.dispose();
	pointTexture.dispose();
	directionTexture.dispose();
	renderer.dispose();
	canvas.remove();
	return result;
}

export async function navigationWitness(backend: 'webgpu' | 'webgl2') {
	try {
		const slab = buildAdaptive('slab', new BoxGeometry(1.6, 1.0, 0.4));
		const steppedShape = new Shape();
		steppedShape.moveTo(-0.7, -0.4);
		steppedShape.lineTo(0.7, -0.4);
		steppedShape.lineTo(0.7, 0.0);
		steppedShape.lineTo(0.0, 0.0);
		steppedShape.lineTo(0.0, 0.4);
		steppedShape.lineTo(-0.7, 0.4);
		steppedShape.closePath();
		const steppedGeometry = new ExtrudeGeometry(steppedShape, {
			depth: 0.5,
			bevelEnabled: false,
			curveSegments: 1,
		});
		steppedGeometry.translate(0, 0, -0.25);
		const stepped = buildAdaptive('stepped', steppedGeometry);
		const concave = buildAdaptive('concave', new TorusGeometry(0.55, 0.22, 12, 32));
		const sphere = await sphereWitness(backend);
		const solids = [slab, stepped, concave].map((value) => {
			const { info: _info, table: _table, ...rest } = value as unknown as Record<
				string,
				unknown
			>;
			return rest;
		});
		const all = [...solids, sphere];
		const gates = {
			allSolidsPass: all.every((value) => value.pass === true),
		};
		return {
			backend,
			pass: gates.allSolidsPass,
			gates,
			solids,
			sphere,
			tolerance: SOLID_EXIT_TOLERANCE,
		};
	} catch (error) {
		return {
			backend,
			pass: false,
			error: error instanceof Error ? (error.stack ?? error.message) : String(error),
		};
	}
}
