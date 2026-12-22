/**
 * The raster form of an accepted analytic sphere (rendering contract, "one physical
 * surface per occurrence").
 *
 * The drawn triangles are only a conservative proxy. Every fragment intersects its own
 * view ray with the sphere, discards a miss, and writes the exact depth, position,
 * normal and facing; the same material does so again in a shadow pass, from the light's
 * view. The unit tessellation (radius 0.5) stays the mesh's geometry.
 *
 * - **Coverage is per sample.** The ray runs through a `sample`-interpolated varying, so
 *   a multisampled target shades each sample at its own position. A centre-interpolated
 *   ray would give a whole pixel one answer and alias the silhouette.
 * - **The proxy is conservative.** `sphereProxyScale` is the reciprocal of the actual
 *   tessellation's inscribed radius; the vertex stage adds the rasterizer's own vertex
 *   grid. In the colour pass the proxy is point-reflected, so front-face culling keeps
 *   its far side: it covers the sphere from outside, from inside, and across the near
 *   plane. Its clip depth is a constant, so neither depth plane can cut it.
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

// The TSL graph is fluent and mixes node classes freely, as in the sibling materials.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tsl = any;

/** The unit sphere geometry's radius; a mesh transform scales it to size. */
export const UNIT_SPHERE_RADIUS = 0.5;
/** Vertex positions snap to at worst a 1/256 px grid; the proxy keeps twice that clear. */
const VERTEX_GRID_PIXELS = 1 / 128;
/** Relative float32 headroom of the transformed proxy planes. */
const FLOAT_HEADROOM = 1 + 2 ** -20;

const scales = new WeakMap<BufferGeometry, number | null>();

/**
 * The factor that makes this tessellation contain its own unit sphere, or null when the
 * geometry is not a closed convex triangulation inscribed in it. The largest sphere a
 * convex body with the origin inside contains has the radius of its nearest face plane.
 */
export function sphereProxyScale(geometry: BufferGeometry): number | null {
	const known = scales.get(geometry);
	if (known !== undefined) return known;
	const scale = measureProxyScale(geometry);
	scales.set(geometry, scale);
	return scale;
}

function measureProxyScale(geometry: BufferGeometry): number | null {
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
		for (const p of [a, b, c])
			if (Math.abs(Math.hypot(...p) - UNIT_SPHERE_RADIUS) > 1e-6) return null;
		const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
		const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
		const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
		const length = Math.hypot(n[0]!, n[1]!, n[2]!);
		if (!(length > 1e-12)) return null;
		inscribed = Math.min(inscribed, (n[0]! * a[0] + n[1]! * a[1] + n[2]! * a[2]) / length);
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
	return inscribed > 0 && edges.size === 0 ? UNIT_SPHERE_RADIUS / inscribed : null;
}

const SphereHit = struct(
	{ point: 'vec3', normal: 'vec3', depth: 'float', near: 'bool', hit: 'bool' },
	'ExactSphereHit',
);

/** The material drawn is the renderer's shared shadow override, not the surface's own. */
const inShadowPass = (builder: Tsl): boolean => builder.material.isShadowPassMaterial === true;

/** The proxy vertex in object space, before the colour pass reflects it. */
function proxyVertex(scale: number): Tsl {
	const view = modelViewMatrix as Tsl;
	const projection = cameraProjectionMatrix as Tsl;
	const radius = view.element(0).xyz.length().mul(UNIT_SPHERE_RADIUS);
	const centre = view.mul(vec4(0, 0, 0, 1)) as Tsl;
	// The clip w at the proxy's farthest point: view depth in perspective, 1 in parallel.
	const reach = vec4(centre.xy, centre.z.sub(radius.mul(2)), 1);
	const w = max(projection.mul(reach).w, 0);
	const size = screenSize as Tsl;
	const pixel = max(
		float(2).div(projection.element(0).x.abs().mul(size.x)),
		float(2).div(projection.element(1).y.abs().mul(size.y)),
	).mul(w);
	const grid = pixel.mul(VERTEX_GRID_PIXELS).div(radius);
	return (positionGeometry as Tsl).mul(float(scale * FLOAT_HEADROOM).add(grid));
}

export type ExactSphereNodes = {
	/** Exact view-space position. */
	readonly positionView: Tsl;
	/** True where the near root is drawn. */
	readonly near: Tsl;
};

/** Bind the exact sphere to one node material. The material must draw only such spheres. */
export function applyExactSphere(material: NodeMaterial, scale: number): ExactSphereNodes {
	const twoSided = material.side === DoubleSide;
	const view = modelViewMatrix as Tsl;
	const projection = cameraProjectionMatrix as Tsl;
	const proxy = proxyVertex(scale);
	const drawn = Fn(
		(builder: Tsl) => view.mul(vec4(inShadowPass(builder) ? proxy : proxy.negate(), 1)).xyz,
	)() as Tsl;
	const through = drawn.toVarying('v_exactSphereRay').setInterpolation('perspective', 'sample');
	const front = new FrontFacingNode() as Tsl;

	const intersect = Fn((builder: Tsl) => {
		const shadow = inShadowPass(builder);
		const parallel = projection.element(3).element(3).equal(1);
		const centre = view.element(3).xyz;
		const radius = view.element(0).xyz.length().mul(UNIT_SPHERE_RADIUS).toVar();
		const origin = select(parallel, vec3(through.xy, 0), vec3(0)).toVar();
		const direction = select(parallel, vec3(0, 0, -1), through.normalize()).toVar();
		const toCentre = centre.sub(origin).toVar();
		const along = toCentre.dot(direction).toVar();
		// The discriminant from the ray's distance to the centre keeps float32 precision
		// for a small sphere far away; b² − 4ac does not.
		const away = toCentre.sub(direction.mul(along)).toVar();
		const discriminant = radius.mul(radius).sub(away.dot(away)).toVar();
		const half = sqrt(max(discriminant, 0)).toVar();
		const clipOf = (t: Tsl) => projection.mul(vec4(origin.add(direction.mul(t)), 1));
		const seen = (clip: Tsl) =>
			clip.w.greaterThan(0).and(clip.z.greaterThanEqual(0)).and(clip.z.lessThanEqual(clip.w));
		const tNear = along.sub(half).toVar();
		const nearClip = clipOf(tNear).toVar();
		const farClip = clipOf(along.add(half)).toVar();
		const covered = discriminant.greaterThanEqual(0);
		const nearSeen = covered.and(seen(nearClip)).toVar();
		const farSeen = covered.and(seen(farClip));
		// Colour: one reflected layer, near root first. Shadow: the drawn side is the root.
		const near = (shadow ? front : nearSeen).toVar();
		const hit = shadow
			? select(front, nearSeen, farSeen)
			: front.and(twoSided ? nearSeen.or(farSeen) : nearSeen);
		const t = select(near, tNear, along.add(half));
		const clip = select(near, nearClip, farClip) as Tsl;
		const point = origin.add(direction.mul(t)).toVar();
		return (SphereHit as Tsl)(point, point.sub(centre).div(radius), clip.z.div(clip.w), near, hit);
	})() as Tsl;
	// Fragment overrides evaluate varyings in place; the ray must stay a real varying.
	const surface = context(
		intersect.toVar('exactSphere') as never,
		{
			inlineVaryings: false,
		} as never,
	) as Tsl;
	const get = (name: string) => surface.get(name);

	const point = get('point');
	const normal = get('normal');
	const rotation = mat3(view) as Tsl;
	const scaleView = view.element(0).xyz.length();
	const localNormal = rotation.transpose().mul(normal).div(scaleView);
	const worldPoint = (cameraWorldMatrix as Tsl).mul(vec4(point, 1)).xyz;
	const worldNormal = (cameraWorldMatrix as Tsl).mul(vec4(normal, 0)).xyz.normalize();
	const parallel = projection.element(3).element(3).equal(1);
	const localPoint = localNormal.mul(UNIT_SPHERE_RADIUS);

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
	material.userData.biskiqExactSphere = scale;
	material.needsUpdate = true;
	return { positionView: point, near: get('near') };
}

/** The proxy scale a material's exact sphere was bound with, or null for triangles. */
export function exactSphereScale(material: Material): number | null {
	const scale: unknown = material.userData.biskiqExactSphere;
	return typeof scale === 'number' ? scale : null;
}

/** Drop a copied binding: a clone that draws something else (points, triangles). */
export function clearExactSphere(material: NodeMaterial): void {
	const target = material as NodeMaterial & {
		contextNode: unknown;
		castShadowPositionNode: unknown;
	};
	target.vertexNode = null;
	target.depthNode = null;
	target.castShadowPositionNode = null;
	target.contextNode = null;
	delete material.userData.biskiqExactSphere;
	material.needsUpdate = true;
}
