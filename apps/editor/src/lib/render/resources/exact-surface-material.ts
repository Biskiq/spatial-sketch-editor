/**
 * The raster form of an accepted analytic surface (rendering contract, "one physical
 * surface per occurrence").
 *
 * The drawn triangles are only a conservative proxy. Every fragment intersects its own
 * view ray with the solid, discards a miss, and writes the exact depth, position,
 * normal and facing; the same material does so again in a shadow pass, from the light's
 * view. The unit tessellation (radius 0.5, and height 1 for a cylinder) stays the mesh's
 * geometry.
 *
 * - **Coverage is per sample.** The ray runs through a `sample`-interpolated varying, so
 *   a multisampled target shades each sample at its own position. A centre-interpolated
 *   ray would give a whole pixel one answer and alias the silhouette.
 * - **The proxy is conservative.** `surfaceProxy` measures the reciprocal of the actual
 *   tessellation's inscribed radius; the vertex stage adds the rasterizer's own vertex
 *   grid. In the colour pass the proxy is point-reflected, so front-face culling keeps
 *   its far side: it covers the solid from outside, from inside, and across the near
 *   plane. Its clip depth is a constant, so neither depth plane can cut it. Both solids
 *   are convex and symmetric about their centre, which is what the reflection needs.
 * - **Facing follows the triangles.** A one-sided material shows the near root only; a
 *   two-sided one shows the far root when the near one is behind the near plane.
 *   Normals stay outward and `frontFacing` reads which root was used. In a shadow pass
 *   the drawn side selects the root exactly as it selected a triangle side.
 */
import { DoubleSide, type BufferGeometry, type Material } from 'three';
import type { NodeMaterial } from 'three/webgpu';
import { FrontFacingNode } from 'three/webgpu';
import {
	cameraProjectionMatrix,
	cameraWorldMatrix,
	context,
	Fn,
	float,
	frontFacing,
	mat3,
	max,
	min,
	modelViewMatrix,
	normalGeometry,
	normalLocal,
	normalViewGeometry,
	normalWorldGeometry,
	overrideNodes,
	positionGeometry,
	positionLocal,
	positionView,
	positionViewDirection,
	positionWorld,
	positionWorldDirection,
	screenSize,
	select,
	sqrt,
	struct,
	vec3,
	vec4,
} from 'three/tsl';
import { ANALYTIC_RADIUS, type AnalyticKind } from '../optics/exact-surface';

// The TSL graph is fluent and mixes node classes freely, as in the sibling materials.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tsl = any;

/** Vertex positions snap to at worst a 1/256 px grid; the proxy keeps twice that clear. */
const VERTEX_GRID_PIXELS = 1 / 128;
/** Relative float32 headroom of the transformed proxy planes. */
const FLOAT_HEADROOM = 1 + 2 ** -20;

/**
 * How a material draws one kind of exact surface: the factor that makes the tessellation
 * contain the solid. One object per `key`, so equal bindings are identical.
 */
export type SurfaceProxy = {
	readonly kind: AnalyticKind;
	readonly scale: number;
	readonly key: string;
};

const interned = new Map<string, SurfaceProxy>();
const measured: Record<AnalyticKind, WeakMap<BufferGeometry, SurfaceProxy | null>> = {
	sphere: new WeakMap(),
	cylinder: new WeakMap(),
};

/**
 * The proxy of this tessellation, or null when it is not a closed convex triangulation
 * inscribed in the unit solid. For a cylinder that is a prism: caps at both ends and
 * sides parallel to the axis, so only its section needs enlarging.
 */
export function surfaceProxy(kind: AnalyticKind, geometry: BufferGeometry): SurfaceProxy | null {
	const known = measured[kind].get(geometry);
	if (known !== undefined) return known;
	const scale = measureProxyScale(kind, geometry);
	let proxy: SurfaceProxy | null = null;
	if (scale !== null) {
		const key = `${kind}=${scale}`;
		proxy = interned.get(key) ?? Object.freeze({ kind, scale, key });
		interned.set(key, proxy);
	}
	measured[kind].set(geometry, proxy);
	return proxy;
}

/** The largest solid about the origin that a convex body contains touches its nearest face. */
function measureProxyScale(kind: AnalyticKind, geometry: BufferGeometry): number | null {
	const position = geometry.getAttribute('position');
	const count = geometry.index?.count ?? position?.count ?? 0;
	if (!position || count < 12 || count % 3 !== 0) return null;
	const at = (i: number): [number, number, number] => {
		const v = geometry.index ? geometry.index.getX(i) : i;
		return [position.getX(v), position.getY(v), position.getZ(v)];
	};
	const weld = ([x, y, z]: readonly number[]) =>
		`${Math.round(x! * 1e6)},${Math.round(y! * 1e6)},${Math.round(z! * 1e6)}`;
	const edges = new Map<string, number>();
	let inscribed = Infinity;
	for (let i = 0; i < count; i += 3) {
		const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
		for (const p of [a, b, c]) if (!onUnitSurface(kind, p)) return null;
		const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
		const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
		const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
		const length = Math.hypot(n[0]!, n[1]!, n[2]!);
		if (!(length > 1e-12)) return null;
		const reach = (n[0]! * a[0] + n[1]! * a[1] + n[2]! * a[2]) / length;
		if (kind === 'cylinder' && Math.abs(n[1]!) > 0.5 * length) {
			// A cap: flat, at its end, facing out. It needs no enlarging.
			if (Math.abs(reach - ANALYTIC_RADIUS) > 1e-6 || Math.abs(n[1]!) < (1 - 1e-9) * length)
				return null;
		} else {
			if (kind === 'cylinder' && Math.abs(n[1]!) > 1e-6 * length) return null;
			inscribed = Math.min(inscribed, reach);
		}
		for (const [p, q] of [
			[a, b],
			[b, c],
			[c, a],
		] as const) {
			const [from, to] = [weld(p), weld(q)];
			const forward = `${from}|${to}`;
			const backward = `${to}|${from}`;
			const open = edges.get(backward) ?? 0;
			if (open > 1) edges.set(backward, open - 1);
			else if (open === 1) edges.delete(backward);
			else edges.set(forward, (edges.get(forward) ?? 0) + 1);
		}
	}
	return inscribed > 0 && Number.isFinite(inscribed) && edges.size === 0
		? ANALYTIC_RADIUS / inscribed
		: null;
}

/** Whether a vertex lies where an inscribed tessellation of the unit solid may have one. */
function onUnitSurface(kind: AnalyticKind, p: readonly [number, number, number]): boolean {
	const at = (value: number, target: number) => Math.abs(value - target) <= 1e-6;
	if (kind === 'sphere') return at(Math.hypot(...p), ANALYTIC_RADIUS);
	const across = Math.hypot(p[0], p[2]);
	return at(Math.abs(p[1]), ANALYTIC_RADIUS) && (at(across, ANALYTIC_RADIUS) || at(across, 0));
}

const SurfaceHit = struct(
	{ point: 'vec3', normal: 'vec3', depth: 'float', near: 'bool', hit: 'bool' },
	'ExactSurfaceHit',
);

/** The material drawn is the renderer's shared shadow override, not the surface's own. */
const inShadowPass = (builder: Tsl): boolean => builder.material.isShadowPassMaterial === true;

/** The proxy vertex in object space, before the colour pass reflects it. */
function proxyVertex({ kind, scale }: SurfaceProxy): Tsl {
	const view = modelViewMatrix as Tsl;
	const projection = cameraProjectionMatrix as Tsl;
	const radius = view.element(0).xyz.length().mul(ANALYTIC_RADIUS);
	const centre = view.mul(vec4(0, 0, 0, 1)) as Tsl;
	const half = view.element(1).xyz.length().mul(ANALYTIC_RADIUS);
	const extent = kind === 'sphere' ? radius : sqrt(radius.mul(radius).add(half.mul(half)));
	// The clip w at the proxy's farthest point: view depth in perspective, 1 in parallel.
	const reach = vec4(centre.xy, centre.z.sub(extent.mul(2)), 1);
	const w = max(projection.mul(reach).w, 0);
	const size = screenSize as Tsl;
	const pixel = max(
		float(2).div(projection.element(0).x.abs().mul(size.x)),
		float(2).div(projection.element(1).y.abs().mul(size.y)),
	).mul(w);
	const grid = pixel.mul(VERTEX_GRID_PIXELS);
	const across = float(scale * FLOAT_HEADROOM).add(grid.div(radius));
	if (kind === 'sphere') return (positionGeometry as Tsl).mul(across);
	const along = float(FLOAT_HEADROOM).add(grid.div(half));
	return (positionGeometry as Tsl).mul(vec3(across, along, across));
}

type Roots = {
	/** Not negative where the ray meets the solid. */
	readonly covered: Tsl;
	readonly near: Tsl;
	readonly far: Tsl;
	/** The outward normal at a boundary point, given whether it is the near root. */
	readonly normal: (point: Tsl, near: Tsl) => Tsl;
};

function sphereRoots(view: Tsl, origin: Tsl, direction: Tsl): Roots {
	const centre = view.element(3).xyz;
	const radius = view.element(0).xyz.length().mul(ANALYTIC_RADIUS).toVar();
	const toCentre = centre.sub(origin).toVar();
	const along = toCentre.dot(direction).toVar();
	// The discriminant from the ray's distance to the centre keeps float32 precision
	// for a small sphere far away; b² − 4ac does not.
	const away = toCentre.sub(direction.mul(along)).toVar();
	const discriminant = radius.mul(radius).sub(away.dot(away)).toVar();
	const half = sqrt(max(discriminant, 0)).toVar();
	return {
		covered: discriminant.greaterThanEqual(0),
		near: along.sub(half).toVar(),
		far: along.add(half),
		normal: (point) => point.sub(centre).div(radius),
	};
}

/** The slab between the caps cut by an endless round bar, as in `intersectSurface`. */
function cylinderRoots(view: Tsl, origin: Tsl, direction: Tsl): Roots {
	const centre = view.element(3).xyz;
	const radius = view.element(0).xyz.length().mul(ANALYTIC_RADIUS).toVar();
	const height = view.element(1).xyz.length().toVar();
	const axis = view.element(1).xyz.div(height).toVar();
	const half = height.mul(ANALYTIC_RADIUS).toVar();
	const toCentre = centre.sub(origin).toVar();
	const rise = toCentre.dot(axis).toVar();
	const slope = direction.dot(axis).toVar();
	// A ray level with the caps never crosses their planes; a tiny slope puts them far away.
	const climb = select(slope.abs().lessThan(1e-7), float(1e-7), slope).toVar();
	const reach = half.div(climb.abs()).toVar();
	const middle = rise.div(climb).toVar();
	const slabNear = middle.sub(reach).toVar();
	const slabFar = middle.add(reach).toVar();
	const offset = toCentre.sub(axis.mul(rise)).toVar();
	const across = direction.sub(axis.mul(slope)).toVar();
	const square = max(across.dot(across), 1e-12).toVar();
	const along = offset.dot(across).div(square).toVar();
	const away = offset.sub(across.mul(along)).toVar();
	const discriminant = radius.mul(radius).sub(away.dot(away)).toVar();
	const chord = sqrt(max(discriminant, 0).div(square)).toVar();
	const barNear = along.sub(chord).toVar();
	const barFar = along.add(chord).toVar();
	const near = max(slabNear, barNear).toVar();
	const far = min(slabFar, barFar).toVar();
	const facing = select(climb.greaterThan(0), axis, axis.negate()).toVar();
	return {
		covered: discriminant.greaterThanEqual(0).and(near.lessThan(far)),
		near,
		far,
		normal: (point, isNear) => {
			const from = point.sub(centre);
			const side = from.sub(axis.mul(from.dot(axis))).normalize();
			const cap = select(isNear, facing.negate(), facing);
			const onCap = (select as Tsl)(
				isNear,
				slabNear.greaterThan(barNear),
				slabFar.lessThan(barFar),
			);
			return select(onCap, cap, side);
		},
	};
}

export type ExactSurfaceNodes = {
	/** Exact view-space position. */
	readonly positionView: Tsl;
	/** True where the near root is drawn. */
	readonly near: Tsl;
};

/** Bind the exact surface to one node material. The material must draw only such solids. */
export function applyExactSurface(material: NodeMaterial, exact: SurfaceProxy): ExactSurfaceNodes {
	const twoSided = material.side === DoubleSide;
	const view = modelViewMatrix as Tsl;
	const projection = cameraProjectionMatrix as Tsl;
	const proxy = proxyVertex(exact);
	const drawn = Fn(
		(builder: Tsl) => view.mul(vec4(inShadowPass(builder) ? proxy : proxy.negate(), 1)).xyz,
	)() as Tsl;
	const through = drawn.toVarying('v_exactSurfaceRay').setInterpolation('perspective', 'sample');
	const front = new FrontFacingNode() as Tsl;

	const intersect = Fn((builder: Tsl) => {
		const shadow = inShadowPass(builder);
		const parallel = projection.element(3).element(3).equal(1);
		const origin = select(parallel, vec3(through.xy, 0), vec3(0)).toVar();
		const direction = select(parallel, vec3(0, 0, -1), through.normalize()).toVar();
		const roots = (exact.kind === 'sphere' ? sphereRoots : cylinderRoots)(view, origin, direction);
		const clipOf = (t: Tsl) => projection.mul(vec4(origin.add(direction.mul(t)), 1));
		const seen = (clip: Tsl) =>
			clip.w.greaterThan(0).and(clip.z.greaterThanEqual(0)).and(clip.z.lessThanEqual(clip.w));
		const nearClip = clipOf(roots.near).toVar();
		const farClip = clipOf(roots.far).toVar();
		const { covered } = roots;
		const nearSeen = covered.and(seen(nearClip)).toVar();
		const farSeen = covered.and(seen(farClip));
		// Colour: one reflected layer, near root first. Shadow: the drawn side is the root.
		const near = (shadow ? front : nearSeen).toVar();
		const hit = shadow
			? select(front, nearSeen, farSeen)
			: front.and(twoSided ? nearSeen.or(farSeen) : nearSeen);
		const t = select(near, roots.near, roots.far);
		const clip = select(near, nearClip, farClip) as Tsl;
		const point = origin.add(direction.mul(t)).toVar();
		return (SurfaceHit as Tsl)(point, roots.normal(point, near), clip.z.div(clip.w), near, hit);
	})() as Tsl;
	// Fragment overrides evaluate varyings in place; the ray must stay a real varying.
	const surface = context(
		intersect.toVar('exactSurface') as never,
		{
			inlineVaryings: false,
		} as never,
	) as Tsl;
	const get = (name: string) => surface.get(name);

	const point = get('point');
	const normal = get('normal');
	const rotation = mat3(view) as Tsl;
	const localNormal =
		exact.kind === 'sphere'
			? rotation.transpose().mul(normal).div(view.element(0).xyz.length())
			: rotation.transpose().mul(normal).normalize();
	const worldPoint = (cameraWorldMatrix as Tsl).mul(vec4(point, 1)).xyz;
	const worldNormal = (cameraWorldMatrix as Tsl).mul(vec4(normal, 0)).xyz.normalize();
	const parallel = projection.element(3).element(3).equal(1);
	const square = (column: number) => view.element(column).xyz.dot(view.element(column).xyz);
	const localPoint =
		exact.kind === 'sphere'
			? localNormal.mul(ANALYTIC_RADIUS)
			: rotation
					.transpose()
					.mul(point.sub(view.element(3).xyz))
					.div(vec3(square(0), square(1), square(2)));

	const target = material as NodeMaterial & {
		contextNode: unknown;
		castShadowPositionNode: unknown;
	};
	const vertex = (projection as Tsl).mul(vec4(drawn, 1)) as Tsl;
	target.vertexNode = vec4(vertex.xy, vertex.w.mul(0.5), vertex.w) as never;
	target.castShadowPositionNode = proxy;
	target.depthNode = Fn(() => {
		get('hit').not().discard();
		return get('depth');
	})() as never;
	target.contextNode = (overrideNodes as Tsl)(
		[
			[positionLocal, localPoint],
			[positionView, point],
			[positionWorld, worldPoint],
			[
				positionWorldDirection,
				(cameraWorldMatrix as Tsl).mul(vec4(point.sub(view.element(3).xyz), 0)).xyz.normalize(),
			],
			[positionViewDirection, select(parallel, vec3(0, 0, 1), point.negate().normalize())],
			[normalGeometry, localNormal],
			[normalLocal, localNormal],
			[normalViewGeometry, normal],
			[normalWorldGeometry, worldNormal],
			[frontFacing, get('near')],
		],
		null,
		'fragment',
	);
	material.userData.biskiqExactSurface = exact.key;
	material.needsUpdate = true;
	return { positionView: point, near: get('near') };
}

/** The exact surface a material was bound to draw, or null for triangles. */
export function exactSurfaceOf(material: Material): SurfaceProxy | null {
	const key: unknown = material.userData.biskiqExactSurface;
	return typeof key === 'string' ? (interned.get(key) ?? null) : null;
}

/** Drop a copied binding: a clone that draws something else (points, triangles). */
export function clearExactSurface(material: NodeMaterial): void {
	const target = material as NodeMaterial & {
		contextNode: unknown;
		castShadowPositionNode: unknown;
	};
	target.vertexNode = null;
	target.depthNode = null;
	target.castShadowPositionNode = null;
	target.contextNode = null;
	delete material.userData.biskiqExactSurface;
	material.needsUpdate = true;
}
