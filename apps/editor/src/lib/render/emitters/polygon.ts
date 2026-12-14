/**
 * G1's exact unblocked diffuse irradiance from a uniform one-sided Lambertian
 * polygon: the horizon-clipped edge integral.
 *
 * For a receiver at p with unit normal n, form the receiver-to-corner vectors,
 * clip the polygon against the receiver's positive hemisphere (n · x ≥ 0; the
 * clip closes the new horizon edge), and sum over consecutive pairs a, b
 *   atan2(|a × b|, a · b) · n · (a × b) / |a × b|.
 * With consistent winding |sum| / 2π is the form factor F, so E_open = π L F.
 *
 * The emitter's back face is rejected: a receiver on or behind the emitting
 * plane gets nothing. Zero-length and collinear edges contribute nothing (their
 * subtended angle is zero). Contact — the receiver on the emitting plane — is
 * handled explicitly as the one-sided limit from the front: inside the outline
 * the source fills the half-space it emits into, so F = (1 + n · −n_L) / 2 times
 * the interior angle fraction of the outline at p (1 inside, ½ on an edge, the
 * corner angle / 2π at a corner, 0 outside).
 *
 * O(vertices) per receiver; the result is exact for an unobstructed source at
 * finite separation. Occlusion is the finite estimator's job (`estimator.ts`).
 */
import type { Vec3 } from './sampling';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** Relative tolerance for "on the emitting plane", scaled by the outline's extent. */
const CONTACT = 1e-12;

/** Sutherland–Hodgman clip of receiver-relative vectors to n · x ≥ 0. */
export function clipToHemisphere(vectors: readonly Vec3[], n: Vec3): Vec3[] {
	const out: Vec3[] = [];
	for (let i = 0; i < vectors.length; i++) {
		const a = vectors[i]!;
		const b = vectors[(i + 1) % vectors.length]!;
		const da = dot(n, a);
		const db = dot(n, b);
		if (da >= 0) out.push(a);
		if (da >= 0 !== db >= 0) {
			const t = da / (da - db);
			out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
		}
	}
	return out;
}

/** Σ atan2(|a×b|, a·b) n·(a×b)/|a×b| over consecutive pairs of a closed loop. */
function edgeSum(vectors: readonly Vec3[], n: Vec3): number {
	let sum = 0;
	for (let i = 0; i < vectors.length; i++) {
		const a = vectors[i]!;
		const b = vectors[(i + 1) % vectors.length]!;
		const c = cross(a, b);
		const s = length(c);
		if (!(s > 0)) continue; // zero-length or collinear: no subtended angle
		sum += Math.atan2(s, dot(a, b)) * (dot(n, c) / s);
	}
	return sum;
}

/** The outline's interior angle fraction around an in-plane point (0 outside). */
function interiorFraction(vectors: readonly Vec3[], normal: Vec3): number {
	// Signed winding of the outline around p in its own plane, per corner angle.
	let winding = 0;
	for (let i = 0; i < vectors.length; i++) {
		const a = vectors[i]!;
		const b = vectors[(i + 1) % vectors.length]!;
		const la = length(a);
		if (!(la > 0)) {
			// p is this corner: its interior angle between the neighbouring edges.
			const prev = vectors[(i + vectors.length - 1) % vectors.length]!;
			const angle = Math.atan2(length(cross(prev, b)), dot(prev, b));
			return angle / (2 * Math.PI);
		}
		const c = cross(a, b);
		const s = length(c);
		if (!(s > 0) && dot(a, b) < 0) return 0.5; // p lies on this edge
		winding += Math.atan2(dot(normal, c), dot(a, b));
	}
	return Math.min(1, Math.abs(winding) / (2 * Math.PI));
}

/**
 * Form factor F from a one-sided Lambertian polygon (`corners`, consistently
 * wound, emitting toward `emitterNormal`) to a receiver point with unit normal.
 * Unblocked irradiance is E = π L F.
 */
export function polygonFormFactor(
	receiver: Vec3,
	normal: Vec3,
	corners: readonly Vec3[],
	emitterNormal: Vec3,
): number {
	if (corners.length < 3) return 0;
	const vectors = corners.map((corner) => sub(corner, receiver));
	const extent = Math.max(...vectors.map(length), 1e-300);
	// Signed height of the receiver above the emitting face (n_L · (p − c)).
	const height = -dot(emitterNormal, vectors[0]!);
	if (Math.abs(height) <= CONTACT * extent) {
		const fraction = interiorFraction(vectors, emitterNormal);
		return (fraction * (1 - dot(normal, emitterNormal))) / 2;
	}
	if (height < 0) return 0; // behind the one-sided emitter
	const clipped = clipToHemisphere(vectors, normal);
	if (clipped.length < 3) return 0;
	return Math.min(1, Math.abs(edgeSum(clipped, normal)) / (2 * Math.PI));
}

/** The four corners of a rect emitter, wound so their edge sum faces its emitting normal. */
export function rectCorners(rect: { readonly center: Vec3; readonly u: Vec3; readonly v: Vec3 }) {
	const { center: c, u, v } = rect;
	const at = (a: number, b: number): Vec3 => [
		c[0] + a * u[0] + b * v[0],
		c[1] + a * u[1] + b * v[1],
		c[2] + a * u[2] + b * v[2],
	];
	return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)] as const;
}
