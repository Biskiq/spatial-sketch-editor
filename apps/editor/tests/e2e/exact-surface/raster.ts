/** Browser half of the exact surface raster qualification; `raster.mjs` drives it. */
import {
	BasicShadowMap,
	Color,
	CylinderGeometry,
	DepthTexture,
	DirectionalLight,
	DoubleSide,
	Euler,
	FloatType,
	FrontSide,
	HalfFloatType,
	HemisphereLight,
	Matrix4,
	Mesh,
	OrthographicCamera,
	PerspectiveCamera,
	PlaneGeometry,
	PointLight,
	RenderTarget,
	Scene,
	SphereGeometry,
	SpotLight,
	Vector3,
	Vector4,
	type Camera,
} from 'three';
import {
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	QuadMesh,
	WebGPURenderer,
} from 'three/webgpu';
import {
	cameraProjectionMatrix,
	float,
	frontFacing,
	ivec2,
	normalView,
	positionView,
	positionWorld,
	screenCoordinate,
	screenSize,
	select,
	textureLoad,
	uniform,
	vec3,
	vec4,
} from 'three/tsl';
import { applyExactSurface, surfaceProxy, type SurfaceProxy } from '$lib/render/resources/exact-surface-material';

type Tsl = any;
type Case = { name: string; pass: boolean; measured: Record<string, number | string | boolean> };
type Root = { point: Vector3; normal: Vector3; near: boolean; depth: number; facing: number };

/** WebGPU's fixed 4x sample positions, in pixels from the top left. */
const SAMPLES_4 = [
	[0.375, 0.125],
	[0.875, 0.375],
	[0.125, 0.625],
	[0.625, 0.875],
] as const;
const CENTRE = [[0.5, 0.5]] as const;
const W = 160;
const H = 120;

/** One convex solid: its proxy mesh, and an intersection that shares no code with the shader. */
type Shape = {
	readonly kind: 'sphere' | 'cylinder';
	readonly centre: Vector3;
	/** The radius of the ball around it. */
	readonly radius: number;
	/** The same solid with its surface moved out by a share of `radius`. */
	scaled(k: number): Shape;
	/** Entry and exit along a unit ray, with outward normals. */
	roots(o: Vector3, d: Vector3): readonly [Hit, Hit] | null;
	mesh(material: MeshBasicNodeMaterial | MeshStandardNodeMaterial): Mesh;
};
type Hit = { t: number; normal: Vector3 };

const SPHERE = new SphereGeometry(0.5, 32, 24);
const CYLINDER = new CylinderGeometry(0.5, 0.5, 1, 32);
const proxyOf = (kind: Shape['kind']): SurfaceProxy =>
	surfaceProxy(kind, kind === 'sphere' ? SPHERE : CYLINDER)!;

function sphere(centre: Vector3, radius: number, turn = new Euler(0.3, 0.7, -0.2)): Shape {
	return {
		kind: 'sphere',
		centre,
		radius,
		scaled: (k) => sphere(centre, radius * k, turn),
		roots(o, d) {
			const oc = o.clone().sub(centre);
			const b = oc.dot(d);
			const disc = b * b - oc.lengthSq() + radius * radius;
			if (disc < 0) return null;
			const s = Math.sqrt(disc);
			const at = (t: number): Hit => ({
				t,
				normal: oc.clone().addScaledVector(d, t).divideScalar(radius),
			});
			return [at(-b - s), at(-b + s)];
		},
		mesh(material) {
			const mesh = new Mesh(SPHERE, material);
			mesh.position.copy(centre);
			mesh.rotation.copy(turn);
			mesh.scale.setScalar(2 * radius);
			mesh.frustumCulled = false;
			return mesh;
		},
	};
}

function cylinder(centre: Vector3, r: number, half: number, turn = new Euler(0.35, 0.7, -0.45)): Shape {
	const radius = Math.hypot(r, half);
	const axis = new Vector3(0, 1, 0).applyEuler(turn);
	return {
		kind: 'cylinder',
		centre,
		radius,
		scaled: (k) => cylinder(centre, r + (k - 1) * radius, half + (k - 1) * radius, turn),
		roots(o, d) {
			const oc = o.clone().sub(centre);
			let enter: Hit = { t: -Infinity, normal: axis };
			let leave: Hit = { t: Infinity, normal: axis };
			const [h, dh] = [oc.dot(axis), d.dot(axis)];
			if (Math.abs(dh) < 1e-14) {
				if (Math.abs(h) > half) return null;
			} else {
				const s = Math.sign(dh);
				enter = { t: (-s * half - h) / dh, normal: axis.clone().multiplyScalar(-s) };
				leave = { t: (s * half - h) / dh, normal: axis.clone().multiplyScalar(s) };
			}
			const across = oc.clone().addScaledVector(axis, -h);
			const dr = d.clone().addScaledVector(axis, -dh);
			const [a, b, c] = [dr.lengthSq(), across.dot(dr), across.lengthSq() - r * r];
			if (a < 1e-24) return c > 0 || leave.t < enter.t ? null : [enter, leave];
			const disc = b * b - a * c;
			if (disc < 0) return null;
			const s = Math.sqrt(disc);
			const side = (t: number): Hit => ({
				t,
				normal: across.clone().addScaledVector(dr, t).divideScalar(r),
			});
			const [near, far] = [side((-b - s) / a), side((-b + s) / a)];
			if (near.t > enter.t) enter = near;
			if (far.t < leave.t) leave = far;
			return leave.t < enter.t ? null : [enter, leave];
		},
		mesh(material) {
			const mesh = new Mesh(CYLINDER, material);
			mesh.position.copy(centre);
			mesh.rotation.copy(turn);
			mesh.scale.set(2 * r, 2 * half, 2 * r);
			mesh.frustumCulled = false;
			return mesh;
		},
	};
}

/** The independent intersection, in doubles and world space. */
function reference(
	camera: Camera,
	shape: Shape,
	ndcX: number,
	ndcY: number,
	twoSided: boolean,
	root: 'surface' | 'far' = 'surface',
): Root | null {
	const inverse = new Matrix4().copy(camera.projectionMatrix).invert();
	const v = new Vector4(ndcX, ndcY, 0.5, 1).applyMatrix4(inverse);
	const through = new Vector3(v.x / v.w, v.y / v.w, v.z / v.w);
	const ortho = (camera as OrthographicCamera).isOrthographicCamera === true;
	const o = (ortho ? new Vector3(through.x, through.y, 0) : new Vector3()).applyMatrix4(camera.matrixWorld);
	const d = (ortho ? new Vector3(0, 0, -1) : through).transformDirection(camera.matrixWorld);
	const pair = shape.roots(o, d);
	if (!pair) return null;
	const roots = pair.flatMap(({ t, normal }, i) => {
		const point = o.clone().addScaledVector(d, t);
		const view = point.clone().applyMatrix4(camera.matrixWorldInverse);
		const clip = new Vector4(view.x, view.y, view.z, 1).applyMatrix4(camera.projectionMatrix);
		const z = clip.z / clip.w;
		if (!(clip.w > 0 && z >= 0 && z <= 1)) return [];
		return [{ point, normal, near: i === 0, depth: z, facing: Math.abs(d.dot(normal)) }];
	});
	if (root === 'far') return roots.find((r) => !r.near) ?? null;
	return roots.find((r) => r.near) ?? (twoSided ? (roots[0] ?? null) : null);
}

/** Whether the rasterizer's grid decides this sample: its coverage, its side or its face. */
function undecided(grow: Root | null, shrink: Root | null): boolean {
	if (!grow || !shrink) return grow !== shrink;
	return grow.near !== shrink.near || grow.normal.dot(shrink.normal) < 0.9;
}

/**
 * The rasterizer snaps vertices to a 1/256 px grid, so every interpolated value, a
 * triangle's edge included, is only known to that. Samples whose answer changes within
 * it (or within 2e-6 of the radius) are counted, not scored.
 */
function gridOf(camera: Camera, { centre, radius }: Shape, height: number) {
	const w = (camera as OrthographicCamera).isOrthographicCamera
		? 1
		: camera.position.distanceTo(centre) + radius;
	return (2 * w) / (camera.projectionMatrix.elements[5]! * height) / 256;
}

const slackOf = (camera: Camera, shape: Shape, height: number) =>
	Math.max(2e-6, gridOf(camera, shape, height) / shape.radius);

async function draw(
	renderer: WebGPURenderer,
	scene: Scene,
	camera: Camera,
	samples: number,
	width = W,
	height = H,
	intermediate = false,
) {
	const target = new RenderTarget(width, height, {
		samples,
		type: samples > 1 || intermediate ? HalfFloatType : FloatType,
		depthTexture: intermediate ? new DepthTexture(width, height, FloatType) : null,
	});
	renderer.setRenderTarget(target);
	renderer.setClearColor(0x000000, 0);
	renderer.clear();
	renderer.render(scene, camera);
	const raw = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
	renderer.setRenderTarget(null);
	target.dispose();
	const half = raw instanceof Uint16Array;
	const out = new Float32Array(raw.length);
	for (let i = 0; i < raw.length; i++) out[i] = half ? halfToFloat(raw[i]!) : raw[i]!;
	return out;
}

function halfToFloat(h: number) {
	const s = h & 0x8000 ? -1 : 1;
	const e = (h >> 10) & 31;
	const f = h & 1023;
	return e === 0 ? s * 2 ** -14 * (f / 1024) : s * 2 ** (e - 15) * (1 + f / 1024);
}

function look(camera: PerspectiveCamera | OrthographicCamera, from: Vector3, to: Vector3) {
	camera.position.copy(from);
	camera.lookAt(to);
	camera.updateProjectionMatrix();
	camera.updateMatrixWorld(true);
	return camera;
}

async function surfaceCases(renderer: WebGPURenderer, kind: Shape['kind']): Promise<Case[]> {
	const centre = new Vector3(2.1, 1.23, 2.9);
	const shape = kind === 'sphere' ? sphere(centre, 0.38) : cylinder(centre, 0.28, 0.36);
	const radius = shape.radius;
	// How far the surface is from the centre towards the viewer and to the side.
	const [front, beside] = [new Vector3(0, 0, 1), new Vector3(1, 0, 0)].map(
		(d) => shape.roots(centre, d)![1].t,
	) as [number, number];
	const perspective = (from: Vector3, near = 0.1, fov = 45) =>
		look(new PerspectiveCamera(fov, W / H, near, 60), from, centre);
	const views: [string, () => PerspectiveCamera | OrthographicCamera, boolean][] = [
		['front', () => perspective(new Vector3(2.4, 1.5, 5.1)), false],
		['close', () => perspective(new Vector3(2.5, 1.3, 3.25)), false],
		// 5 mm off the surface, looking along it.
		['grazing', () => look(new PerspectiveCamera(45, W / H, 1e-3, 60), new Vector3(2.1 + beside + 0.005, 1.23, 2.9), new Vector3(2.1 + beside + 0.005, 1.23, 1.9)), false],
		['wide-oblique', () => {
			const c = new PerspectiveCamera(100, W / H, 0.05, 60);
			return look(c, new Vector3(2.1, 1.3, 3.9), new Vector3(3.2, 1.8, 3.0));
		}, false],
		['far-small', () => perspective(new Vector3(9, 3, 28)), false],
		['near-plane-cut two-sided', () => perspective(new Vector3(2.1, 1.23, 2.9 + front + 0.12), 0.1225), true],
		['near-plane-cut one-sided', () => perspective(new Vector3(2.1, 1.23, 2.9 + front + 0.12), 0.1225), false],
		['inside two-sided', () => perspective(new Vector3(2.2, 1.3, 3.0)), true],
		['inside one-sided', () => perspective(new Vector3(2.2, 1.3, 3.0)), false],
		['inside proxy shell', () => perspective(new Vector3(2.1, 1.23, 2.9 + front + 0.0006), 1e-4), true],
		['parallel', () => look(new OrthographicCamera(-0.6, 0.6, 0.45, -0.45, 0.1, 20), new Vector3(3, 2, 5), centre), false],
	];
	const cases: Case[] = [];
	for (const [name, makeCamera, twoSided] of views) {
		for (const samples of [0, 4]) {
			const camera = makeCamera();
			const material = new MeshBasicNodeMaterial({ side: twoSided ? DoubleSide : FrontSide });
			applyExactSurface(material, proxyOf(kind));
			const scene = new Scene();
			scene.add(shape.mesh(material));
			const origin = uniform(centre) as Tsl;
			const outputs: Record<string, Tsl> = {
				position: vec4((positionWorld as Tsl).sub(origin), 1),
				normal: vec4(normalView as Tsl, select(frontFacing as Tsl, float(1), float(0))),
				sample: (() => {
					const clip = (cameraProjectionMatrix as Tsl).mul(vec4(positionView as Tsl, 1));
					const p = clip.xy.div(clip.w).mul(0.5).add(0.5).mul(screenSize as Tsl).fract();
					return vec4(p.x.mul(p.x), p.y.mul(p.y), 0, 1);
				})(),
			};
			const got: Record<string, Float32Array> = {};
			for (const [key, node] of Object.entries(outputs)) {
				material.outputNode = node;
				material.needsUpdate = true;
				got[key] = await draw(renderer, scene, camera, samples);
			}
			const slack = slackOf(camera, shape, H);
			const at = samples === 4 ? SAMPLES_4 : CENTRE;
			let wrong = 0;
			let boundary = 0;
			let covered = 0;
			let positionError = 0;
			let normalError = 0;
			let facingError = 0;
			let sampleError = 0;
			for (let y = 0; y < H; y++)
				for (let x = 0; x < W; x++) {
					const i = 4 * (y * W + x);
					const sum = { n: 0, p: new Vector3(), nv: new Vector3(), f: 0, x2: 0, y2: 0, facing: 1 };
					let tight = false;
					for (const [sx, sy] of at) {
						const ndc: [number, number] = [((x + sx) / W) * 2 - 1, 1 - ((y + sy) / H) * 2];
						const grow = reference(camera, shape.scaled(1 + slack), ...ndc, twoSided);
						const shrink = reference(camera, shape.scaled(1 - slack), ...ndc, twoSided);
						if (undecided(grow, shrink)) tight = true;
						const r = reference(camera, shape, ...ndc, twoSided);
						if (!r) continue;
						sum.n++;
						sum.p.add(r.point.clone().sub(centre));
						const n = r.normal.clone().transformDirection(camera.matrixWorldInverse);
						sum.facing = Math.min(sum.facing, r.facing);
						sum.nv.addScaledVector(n, r.near ? 1 : -1 * (twoSided ? 1 : -1));
						sum.f += r.near ? 1 : 0;
						sum.x2 += sx * sx;
						sum.y2 += (1 - sy) ** 2;
					}
					covered += sum.n;
					const seen = got.position![i + 3]! * at.length;
					if (tight) {
						boundary++;
						continue;
					}
					if (Math.abs(seen - sum.n) > 0.02) {
						wrong++;
						continue;
					}
					if (sum.n === 0) continue;
					// A root's distance is ill-conditioned at the silhouette in any precision;
					// one sample is scored by its error across the surface, not along the ray.
					const k = 1 / at.length;
					const facing = at.length === 1 ? sum.facing : 1;
					// Averaged samples hold rounding too, so the grid's stretch is taken off instead.
					const stretch =
						at.length === 1
							? 0
							: Math.SQRT2 * gridOf(camera, shape, H) * (1 / Math.max(0.05, sum.facing) - 1);
					for (const [c, v] of sum.p.toArray().entries())
						positionError = Math.max(positionError, facing * Math.abs(got.position![i + c]! - v * k) - stretch);
					for (const [c, v] of sum.nv.toArray().entries())
						normalError = Math.max(normalError, facing * Math.abs(got.normal![i + c]! - v * k));
					facingError = Math.max(facingError, Math.abs(got.normal![i + 3]! - sum.f * k));
					sampleError = Math.max(
						sampleError,
						Math.abs(got.sample![i]! - sum.x2 * k),
						Math.abs(got.sample![i + 1]! - sum.y2 * k),
					);
				}
			const grid = Math.SQRT2 * gridOf(camera, shape, H);
			const expectEmpty = name === 'inside one-sided';
			cases.push({
				name: `${kind} ${name} x${samples || 1}`,
				pass:
					wrong === 0 &&
					(expectEmpty ? covered === 0 : covered >= 12) &&
					positionError < grid + (samples ? 5e-4 : 2e-6) &&
					normalError < grid / (kind === 'sphere' ? radius : 0.28) + (samples ? 1.2e-3 : 5e-6) &&
					facingError < 1e-3 &&
					sampleError < 0.004,
				measured: { covered, wrong, boundary, positionError, normalError, facingError, sampleError },
			});
			material.dispose();
		}
	}
	return cases;
}

/** Many poses and sizes, coverage only: the proxy never loses a sample. */
async function coverageSweep(renderer: WebGPURenderer, kind: Shape['kind']): Promise<Case> {
	let seed = 7;
	const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	const material = new MeshBasicNodeMaterial();
	applyExactSurface(material, proxyOf(kind));
	material.outputNode = vec4(1) as never;
	let wrong = 0;
	let covered = 0;
	let boundary = 0;
	for (let pose = 0; pose < 60; pose++) {
		const radius = 0.05 + 0.6 * random();
		const centre = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5);
		const eye = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
		const range = radius * (1.02 + 60 * random() ** 4);
		const camera = look(new PerspectiveCamera(30 + 60 * random(), W / H, 0.001, 100), eye.multiplyScalar(range).add(centre), centre.clone().add(new Vector3(random(), random(), random()).multiplyScalar(0.3 * range)));
		const scene = new Scene();
		const turn = new Euler(6 * random(), 6 * random(), 6 * random());
		const lean = 0.15 + 1.2 * random();
		const shape =
			kind === 'sphere'
				? sphere(centre, radius, turn)
				: cylinder(centre, radius * Math.cos(lean), radius * Math.sin(lean), turn);
		scene.add(shape.mesh(material));
		const pixels = await draw(renderer, scene, camera, 4);
		const slack = slackOf(camera, shape, H);
		for (let y = 0; y < H; y++)
			for (let x = 0; x < W; x++) {
				let count = 0;
				let tight = false;
				for (const [sx, sy] of SAMPLES_4) {
					const ndc: [number, number] = [((x + sx) / W) * 2 - 1, 1 - ((y + sy) / H) * 2];
					const at = (k: number) => reference(camera, shape.scaled(k), ...ndc, false) !== null;
					if (at(1 + slack) !== at(1 - slack)) tight = true;
					if (at(1)) count++;
				}
				covered += count;
				if (tight) boundary++;
				else if (Math.abs(pixels[4 * (y * W + x) + 3]! * 4 - count) > 0.02) wrong++;
			}
	}
	return { name: `${kind} coverage over 60 poses x4`, pass: wrong === 0 && covered > 1e5, measured: { covered, wrong, boundary } };
}

/** Real depth: an ordinary plane cuts the solid; each sample keeps the nearer surface. */
async function depthCases(renderer: WebGPURenderer, kind: Shape['kind']): Promise<Case[]> {
	const centre = new Vector3(0, 0, 0);
	const shape = kind === 'sphere' ? sphere(centre, 0.34) : cylinder(centre, 0.28, 0.36);
	const radius = kind === 'sphere' ? 0.34 : shape.roots(centre, new Vector3(0, 0, 1))![1].t;
	const cases: Case[] = [];
	for (const [name, offset, tilt] of [
		['tangent plane 1 mm in front', radius + 1e-3, 0],
		['plane cutting the front cap', radius - 5e-3, 0.02],
		['plane through the middle', 0.05, 0.6],
		['plane behind', -radius - 0.02, 0],
	] as const)
		for (const [samples, intermediate] of [
			[0, false],
			[4, false],
			[0, true],
			[4, true],
		] as const) {
			const camera = look(new PerspectiveCamera(30, W / H, 0.1, 60), new Vector3(0.1, 0.2, 2), centre);
			const material = new MeshBasicNodeMaterial();
			applyExactSurface(material, proxyOf(kind));
			material.outputNode = vec4(1, 0, 0, 1) as never;
			const wall = new MeshBasicNodeMaterial({ side: DoubleSide });
			wall.outputNode = vec4(0, 1, 0, 1) as never;
			const plane = new Mesh(new PlaneGeometry(6, 6), wall);
			plane.rotation.y = tilt;
			plane.position.z = offset;
			plane.updateMatrixWorld(true);
			const scene = new Scene();
			const ball = shape.mesh(material);
			// Drawing the plane first and last covers both depth-test and depth-write.
			const order = samples ? 1 : -1;
			plane.renderOrder = order;
			scene.add(ball, plane);
			const pixels = await draw(renderer, scene, camera, samples, W, H, intermediate);
			const n = new Vector3(0, 0, 1).transformDirection(plane.matrixWorld);
			const slack = slackOf(camera, shape, H);
			let wrong = 0;
			let ball1 = 0;
			let boundary = 0;
			for (let y = 0; y < H; y++)
				for (let x = 0; x < W; x++) {
					const at = samples === 4 ? SAMPLES_4 : CENTRE;
					let count = 0;
					let tight = false;
					for (const [sx, sy] of at) {
						const ndcX = ((x + sx) / W) * 2 - 1;
						const ndcY = 1 - ((y + sy) / H) * 2;
						const r = reference(camera, shape, ndcX, ndcY, false);
						if (undecided(reference(camera, shape.scaled(1 + slack), ndcX, ndcY, false), reference(camera, shape.scaled(1 - slack), ndcX, ndcY, false))) tight = true;
						if (!r) continue;
						const d = r.point.clone().sub(camera.position).normalize();
						const t = plane.position.clone().sub(camera.position).dot(n) / d.dot(n);
						const gap = t - r.point.distanceTo(camera.position);
						if (Math.abs(gap) < 5e-6 + gridOf(camera, shape, H) / Math.max(0.05, r.facing)) tight = true;
						if (gap > 0) count++;
					}
					ball1 += count;
					if (tight) {
						boundary++;
						continue;
					}
					if (Math.abs(pixels[4 * (y * W + x)]! * at.length - count) > 0.02) wrong++;
				}
			cases.push({
				name: `${kind} depth ${name} x${samples || 1}${intermediate ? ' depth-texture target' : ''}`,
				pass: wrong === 0,
				measured: { wrong, samples: ball1, boundary },
			});
			material.dispose();
			wall.dispose();
		}
	return cases;
}

async function shadowCases(renderer: WebGPURenderer, kind: Shape['kind']): Promise<Case[]> {
	const centre = new Vector3(0.2, 0.5, -0.1);
	const shape = kind === 'sphere' ? sphere(centre, 0.38) : cylinder(centre, 0.28, 0.36);
	const top = shape.roots(centre, new Vector3(0, 1, 0))![1].t;
	const cases: Case[] = [];
	const N = 256;
	const lights: [string, () => DirectionalLight | SpotLight][] = [
		['directional', () => {
			const l = new DirectionalLight(0xffffff, 3);
			l.position.set(2, 4, 1.5);
			Object.assign(l.shadow.camera, { left: -1.2, right: 1.2, top: 1.2, bottom: -1.2, near: 0.5, far: 12 });
			return l;
		}],
		['directional grazing', () => {
			const l = new DirectionalLight(0xffffff, 3);
			l.position.set(5, 0.7, 1);
			Object.assign(l.shadow.camera, { left: -1.2, right: 1.2, top: 1.2, bottom: -1.2, near: 0.5, far: 12 });
			return l;
		}],
		['spot', () => {
			const l = new SpotLight(0xffffff, 30, 0, 0.5);
			l.position.set(0.9, 2.1, 0.7);
			l.shadow.camera.near = 0.05;
			l.shadow.camera.far = 8;
			return l;
		}],
		['spot 30 mm from the surface', () => {
			const l = new SpotLight(0xffffff, 30, 0, 1.2);
			l.position.copy(centre).add(new Vector3(0, top + 0.03, 0.0001));
			l.shadow.camera.near = 0.01;
			l.shadow.camera.far = 8;
			return l;
		}],
	];
	for (const [name, make] of lights)
		for (const side of [FrontSide, DoubleSide]) {
			const light = make();
			light.castShadow = true;
			light.shadow.mapSize.set(N, N);
			light.target.position.copy(centre);
			const material = new MeshStandardNodeMaterial({ side });
			applyExactSurface(material, proxyOf(kind));
			const ball = shape.mesh(material);
			ball.castShadow = true;
			const floor = new Mesh(new PlaneGeometry(4, 4), new MeshStandardNodeMaterial());
			floor.rotation.x = -Math.PI / 2;
			floor.receiveShadow = true;
			const scene = new Scene();
			scene.add(light, light.target, ball, floor);
			const camera = look(new PerspectiveCamera(50, W / H, 0.1, 30), new Vector3(1, 2, 4), centre);
			await draw(renderer, scene, camera, 4);
			const map = (light.shadow as unknown as { map: { depthTexture: DepthTexture } }).map;
			const quad = new QuadMesh(new MeshBasicNodeMaterial());
			(quad.material as MeshBasicNodeMaterial).outputNode = vec4(
				vec3((textureLoad(map.depthTexture, ivec2((screenCoordinate as Tsl).xy)) as Tsl).x),
				1,
			) as never;
			const target = new RenderTarget(N, N, { type: FloatType });
			renderer.setRenderTarget(target);
			quad.render(renderer);
			const texels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, N, N)) as Float32Array;
			renderer.setRenderTarget(null);
			const shadowCamera = light.shadow.camera as Camera;
			const slack = slackOf(shadowCamera, shape, N);
			let wrong = 0;
			let covered = 0;
			let boundary = 0;
			let depthError = 0;
			for (let y = 0; y < N; y++)
				for (let x = 0; x < N; x++) {
					const ndc: [number, number] = [((x + 0.5) / N) * 2 - 1, 1 - ((y + 0.5) / N) * 2];
					const get = (k: number) =>
						side === FrontSide
							? reference(shadowCamera, shape.scaled(k), ...ndc, false, 'far')
							: reference(shadowCamera, shape.scaled(k), ...ndc, true);
					const r = get(1);
					if (undecided(get(1 + slack), get(1 - slack))) {
						boundary++;
						continue;
					}
					const z = texels[4 * (y * N + x)]!;
					if (r) covered++;
					if (r === null ? z < 1 : z >= 1) {
						wrong++;
						continue;
					}
					if (r) depthError = Math.max(depthError, Math.abs(z - r.depth));
				}
			cases.push({
				name: `${kind} shadow ${name} ${side === FrontSide ? 'one-sided' : 'two-sided'}`,
				pass: wrong === 0 && covered > 100 && depthError < 2e-4,
				measured: { covered, wrong, boundary, depthError },
			});
			target.dispose();
		}
	if (kind === 'sphere') cases.push(await pointShadow(renderer));
	return cases;
}

/** A cube shadow map: the lit/shadowed edge on the floor against the exact tangent cone. */
async function pointShadow(renderer: WebGPURenderer): Promise<Case> {
	const centre = new Vector3(0, 0.5, 0);
	const radius = 0.38;
	const light = new PointLight(0xffffff, 40, 0);
	light.position.set(0.5, 2.2, 0.3);
	light.castShadow = true;
	light.shadow.mapSize.set(1024, 1024);
	light.shadow.camera.near = 0.05;
	light.shadow.camera.far = 10;
	const material = new MeshStandardNodeMaterial();
	applyExactSurface(material, proxyOf('sphere'));
	const ball = sphere(centre, radius).mesh(material);
	ball.castShadow = true;
	const floor = new Mesh(new PlaneGeometry(3, 3), new MeshStandardNodeMaterial({ roughness: 1 }));
	floor.rotation.x = -Math.PI / 2;
	floor.receiveShadow = true;
	const scene = new Scene();
	scene.add(light, ball, floor);
	// Looking up from below would cull the floor; look straight down and mask the ball.
	const camera = new OrthographicCamera(-1.2, 1.2, 0.9, -0.9, 0.1, 10);
	camera.position.set(0, 5, 0);
	camera.up.set(0, 0, -1);
	camera.lookAt(0, 0, 0);
	camera.updateMatrixWorld(true);
	const pixels = await draw(renderer, scene, camera, 0, 480, 360);
	let wrong = 0;
	let shadowed = 0;
	for (let y = 0; y < 360; y++)
		for (let x = 0; x < 480; x++) {
			const px = ((x + 0.5) / 480) * 2.4 - 1.2;
			const pz = ((y + 0.5) / 360) * 1.8 - 0.9;
			if (Math.hypot(px, pz) < radius + 0.01) continue;
			const p = new Vector3(px, 0, pz);
			const d = p.clone().sub(light.position).normalize();
			const oc = centre.clone().sub(light.position);
			const away = Math.sqrt(oc.lengthSq() - oc.dot(d) ** 2);
			// Two shadow texels at this range.
			if (Math.abs(away - radius) < 0.009) continue;
			const dark = away < radius;
			if (dark) shadowed++;
			if (dark !== pixels[4 * (y * 480 + x)]! < 0.01) wrong++;
		}
	return { name: 'shadow point light on the floor', pass: wrong === 0 && shadowed > 500, measured: { wrong, shadowed } };
}

async function shaderText(renderer: WebGPURenderer) {
	const scene = new Scene();
	const material = new MeshStandardNodeMaterial({ metalness: 1, roughness: 0.03 });
	applyExactSurface(material, proxyOf('sphere'));
	const ball = sphere(new Vector3(), 0.38).mesh(material);
	scene.add(ball, new HemisphereLight());
	const camera = look(new PerspectiveCamera(45, W / H, 0.1, 60), new Vector3(0, 0, 2), new Vector3());
	const { fragmentShader } = await (renderer.debug as Tsl).getShaderAsync(scene, camera, ball);
	const input = /@location\(\s*\d+\s*\)\s*(@interpolate\([^)]*\))?\s*(\w*xactSurfaceRay\w*)/.exec(fragmentShader);
	const reads = fragmentShader.split('\n').filter((l: string) => /xactSurfaceRay/.test(l)).map((l: string) => l.trim());
	return { interpolation: input?.[1] ?? null, name: input?.[2] ?? null, reads, fragmentShader };
}

async function timing(renderer: WebGPURenderer) {
	const out: Record<string, number> = {};
	for (const view of ['exhibition', 'fills the view'] as const)
		for (const exact of [false, true, false, true]) {
			const scene = new Scene();
			const light = new DirectionalLight(0xffffff, 3);
			light.position.set(1, 2, 1);
			scene.add(light, new HemisphereLight(0x88aaff, 0x443322, 1));
			scene.background = new Color(0.2, 0.2, 0.2);
			const material = new MeshStandardNodeMaterial({ metalness: 1, roughness: 0.03 });
			if (exact) applyExactSurface(material, proxyOf('sphere'));
			scene.add(sphere(new Vector3(), 0.38).mesh(material));
			const camera = look(new PerspectiveCamera(45, 1.6, 0.1, 60), new Vector3(0, 0, view === 'exhibition' ? 3 : 0.95), new Vector3());
			const target = new RenderTarget(1920, 1200, { samples: 4, type: HalfFloatType });
			renderer.setRenderTarget(target);
			const times: number[] = [];
			for (let i = 0; i < 60; i++) {
				renderer.render(scene, camera);
				await renderer.resolveTimestampsAsync('render');
				if (i >= 20) times.push(renderer.info.render.timestamp);
			}
			renderer.setRenderTarget(null);
			target.dispose();
			times.sort((a, b) => a - b);
			const key = `${view} ${exact ? 'exact' : 'triangles'} ms`;
			out[key] = Math.min(out[key] ?? Infinity, times[times.length >> 1]!);
		}
	return out;
}

(window as Tsl).runExactSurface = async () => {
	const renderer = new WebGPURenderer({ antialias: true, trackTimestamp: true });
	await renderer.init();
	const backend = (renderer.backend as Tsl).isWebGPUBackend ? 'webgpu' : 'other';
	if (backend !== 'webgpu') throw new Error('webgpu-required');
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = BasicShadowMap;
	const { fragmentShader, ...wgsl } = await shaderText(renderer);
	const cases: Case[] = [
		{
			name: 'WGSL ray input is sample-qualified',
			pass: /perspective\s*,\s*sample/.test(wgsl.interpolation ?? '') && wgsl.reads.length > 1,
			measured: { interpolation: String(wgsl.interpolation) },
		},
	];
	for (const kind of ['sphere', 'cylinder'] as const) {
		cases.push(await coverageSweep(renderer, kind));
		for (const run of [surfaceCases, depthCases, shadowCases])
			cases.push(...(await run(renderer, kind)));
	}
	return { backend, wgsl, cases, timing: await timing(renderer), fragmentShader };
};
