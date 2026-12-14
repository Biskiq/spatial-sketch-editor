/**
 * G2 · the production optical frame stage.
 *
 * This module adds **one** resolved background and the reflected secondary views
 * that qualified panes and the single dominant planar mirror need, immediately
 * before the ordinary World draw. The World draw itself is unchanged: the pane
 * and the mirror are drawn once, by the existing renderer, at their actual depth,
 * through the existing presentation (tone mapping, shoulder and ink). The stage
 * never adds a second World output.
 *
 * ## What is resolved, and why
 *
 * - **Background.** A zero-thickness sheet leaves the transmitted direction
 *   unchanged, so the radiance behind a pane pixel is exactly the colour the
 *   world produces at that pixel with every optical receiver hidden. One
 *   half-float pass resolves it. This is the plan's "one extra background pass
 *   for one pane".
 * - **Reflected view.** A planar pane's reflection, and the mirror image, are the
 *   world seen by a camera reflected about the **actual evaluated plane**. One
 *   clipped pass per distinct plane renders it. It sees off-camera geometry, so
 *   neither the pane nor the mirror depends on a history buffer or a screen-space
 *   hit. Receivers are hidden in these views: recursion stops at depth one.
 *
 * Every pass uses the evaluated camera projection, the evaluated world triangles
 * and the existing renderer. There is no parallel renderer and no alternate
 * transport.
 */
import {
	DataTexture,
	FrontSide,
	HalfFloatType,
	LinearFilter,
	Mesh,
	NoToneMapping,
	Plane as ThreePlane,
	Quaternion,
	RGBAFormat,
	RenderTarget,
	Vector2,
	Vector3,
	Vector4,
	type Camera,
	type Material,
	type Object3D,
	type PerspectiveCamera,
	type Texture,
} from 'three';
import {
	abs,
	clamp,
	dot,
	float,
	max,
	normalWorld,
	positionWorld,
	cameraPosition,
	screenUV,
	sqrt,
	texture,
	uniform,
	vec2,
	vec3,
} from 'three/tsl';
import {
	LightingNode,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	type WebGPURenderer,
} from 'three/webgpu';
import {
	fitPlanarMirror,
	mirrorCameraUsable,
	orientToward,
	reflectCamera,
	type CameraPose,
	type Plane,
	type Vec3,
} from './mirror-geometry';
import { MIRROR_MAX_ROUGHNESS, MIRROR_MIN_METALNESS } from './mirror-geometry';
import {
	MAX_PANE_REFLECTIONS,
	SHEET_IOR,
	isQualifiedSheetRoughness,
	srgbToLinear,
} from './sheet-optics';

type TslNode = any;

/** The authored pane surface the shader and the worker both evaluate. */
export type OpticalPaneSurface = {
	readonly colour: string;
	readonly roughness: number;
};

/** How a pane material accepts this frame's resolved sources. */
export type PaneBinding = {
	readonly material: MeshBasicNodeMaterial;
	readonly surface: OpticalPaneSurface;
	setSources(background: Texture | null, reflection: Texture | null, resolution: Vector2): void;
	dispose(): void;
};

const PANE_BINDINGS = new WeakMap<Material, PaneBinding>();
/** The live pane bindings this generation owns; a WeakMap cannot be iterated. */
const paneBindings = new Set<PaneBinding>();

/** The frame stage's handle on a material the store built for a pane, or null. */
export function paneBindingOf(material: Material | null | undefined): PaneBinding | null {
	return material ? (PANE_BINDINGS.get(material) ?? null) : null;
}

function placeholder(): Texture {
	// One opaque white texel: a pane drawn before any resolve is visibly wrong,
	// never silently plausible. The first prepared frame always replaces it.
	const data = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
	data.needsUpdate = true;
	return data;
}

/**
 * r187's unpolarized dielectric Fresnel, mirrored in TSL. The CPU twin is
 * `sheet-optics.ts` `dielectricFresnel`; the probe compares them.
 */
function fresnelNode(cosIncident: TslNode): { reflected: TslNode; transmitted: TslNode } {
	const one = float(1);
	const eta = float(SHEET_IOR);
	const sin2 = one.sub(cosIncident.mul(cosIncident)).div(eta.mul(eta));
	const cosTransmitted = sqrt(max(float(0), one.sub(sin2)));
	const rs = cosIncident
		.sub(eta.mul(cosTransmitted))
		.div(cosIncident.add(eta.mul(cosTransmitted)));
	const rp = eta
		.mul(cosIncident)
		.sub(cosTransmitted)
		.div(eta.mul(cosIncident).add(cosTransmitted));
	const f = clamp(rs.mul(rs).add(rp.mul(rp)).mul(0.5), float(0), one);
	const denominator = one.add(f);
	return { reflected: f.mul(2).div(denominator), transmitted: one.sub(f).div(denominator) };
}

/**
 * The qualified pane material.
 *
 * It is a real mesh node material, not a post effect: the raster draw writes the
 * pane's actual depth, and the fragment combines the resolved background (filtered
 * by the sheet's incoherent two-interface transmission and the authored colour,
 * both in linear light) with the Fresnel-weighted reflected view. The reflected
 * lobe is filtered by the authored roughness with a fixed five-tap kernel, so no
 * history buffer can enter the result.
 */
export function createThinPaneMaterial(surface: OpticalPaneSurface): PaneBinding {
	if (!isQualifiedSheetRoughness(surface.roughness))
		throw new Error('unqualified-sheet-roughness');
	const material = new MeshBasicNodeMaterial();
	material.name = 'biskiq.thin-pane';
	// The plain-data interface tag. The optical capture reads it in the worker
	// without importing any renderer module, so V1 cannot invent a second pane
	// model from a shader it does not understand.
	material.userData.biskiqOpticalPane = {
		colour: surface.colour,
		roughness: surface.roughness,
	};
	// A sheet writes depth: ordinary parallax and occlusion stay the raster's.
	// It is not blended, so it cannot invent a second output path.
	material.transparent = false;
	material.depthWrite = true;
	material.fog = false;
	material.side = FrontSide;

	const resolution = uniform(new Vector2(1, 1));
	const texel = vec2(float(1).div(resolution.x), float(1).div(resolution.y));
	const roughness = float(surface.roughness);
	// Up to ~5 screen pixels at the qualified roughness ceiling. The kernel is a
	// deterministic cross, so the same view resolves the same value.
	const radius = texel.mul(float(1).add(roughness.mul(24)));
	// The reflected camera is built right-handed from the reflected pose, so its
	// image is the physical mirror image with the screen x axis negated. Every
	// reflected lookup therefore flips x; the background is the primary view and
	// must not. Sampling the reflection at the unflipped screenUV would put the
	// world behind the viewer on the wrong side of the pane.
	const reflectedUV = vec2(float(1).sub(screenUV.x), screenUV.y);
	const uv = [
		reflectedUV,
		reflectedUV.add(vec2(radius.x, float(0))),
		reflectedUV.sub(vec2(radius.x, float(0))),
		reflectedUV.add(vec2(float(0), radius.y)),
		reflectedUV.sub(vec2(float(0), radius.y)),
	];
	const background = texture(placeholder(), screenUV) as TslNode;
	const taps = uv.map((coordinate) => texture(placeholder(), coordinate) as TslNode);

	const toViewer = cameraPosition.sub(positionWorld).normalize();
	const cosine = clamp(abs(dot(normalWorld, toViewer)), float(0), float(1));
	const { reflected: rSheet, transmitted: tSheet } = fresnelNode(cosine);
	const blurred = taps[0]!
		.rgb.mul(2)
		.add(taps[1]!.rgb)
		.add(taps[2]!.rgb)
		.add(taps[3]!.rgb)
		.add(taps[4]!.rgb)
		.mul(1 / 6);

	const linearColour = srgbToLinear(surface.colour);
	const filter = vec3(linearColour[0], linearColour[1], linearColour[2]);
	const transmitted = background.rgb.mul(tSheet).mul(filter);
	material.colorNode = transmitted.add(blurred.mul(rSheet)) as never;

	const binding: PaneBinding = {
		material,
		surface,
		setSources(nextBackground, nextReflection, nextResolution) {
			const backgroundTexture = nextBackground ?? placeholder();
			const reflectionTexture = nextReflection ?? placeholder();
			background.value = backgroundTexture as never;
			for (const tap of taps) tap.value = reflectionTexture as never;
			resolution.value.copy(nextResolution);
		},
		dispose() {
			PANE_BINDINGS.delete(material);
			paneBindings.delete(binding);
			material.dispose();
		},
	};
	PANE_BINDINGS.set(material, binding);
	paneBindings.add(binding);
	return binding;
}

/** The mirror's reflected radiance replaces the material's environment term. */
class MirrorRadiance extends LightingNode {
	constructor(private readonly radiance: TslNode) {
		super();
	}
	setup(builder: any) {
		builder.context.radiance.addAssign(this.radiance);
		return null;
	}
}

export type MirrorBinding = { setSource(texture: Texture | null): void; dispose(): void };

const MIRROR_BINDINGS = new WeakMap<Material, MirrorBinding>();
const mirrorBindings = new Set<MirrorBinding>();

export function mirrorBindingOf(material: Material | null | undefined): MirrorBinding | null {
	return material ? (MIRROR_BINDINGS.get(material) ?? null) : null;
}

/**
 * Attach the reflected view to an authored metal material once.
 *
 * The authored colour tints the reflection exactly as a metal's F0 does, and the
 * authored metalness weights it. Direct light and the material's own roughness
 * stay untouched, so the mirror still goes through the material response and the
 * World output once.
 */
export function attachMirrorRadiance(material: Material): MirrorBinding | null {
	const existing = MIRROR_BINDINGS.get(material);
	if (existing) return existing;
	if (!(material instanceof MeshStandardNodeMaterial)) return null;
	// Right-handed reflected camera: its image is the physical mirror image with
	// screen x negated, so the lookup flips x (the pane's `reflectedUV`).
	const node = texture(
		placeholder(),
		vec2(float(1).sub(screenUV.x), screenUV.y),
	) as TslNode;
	const colour = (material as unknown as { color?: { r: number; g: number; b: number } }).color;
	const tint = colour ? [colour.r, colour.g, colour.b] : [1, 1, 1];
	const amount = typeof material.metalness === 'number' ? material.metalness : 1;
	const radiance = node.rgb.mul(vec3(tint[0], tint[1], tint[2])).mul(float(amount));
	const environment = new MirrorRadiance(radiance);
	const previousSetup = material.setupEnvironment;
	const previousEnvNode = material.envNode;
	material.envNode = null;
	material.setupEnvironment = () => environment as never;
	material.needsUpdate = true;
	let disposed = false;
	const binding: MirrorBinding = {
		setSource(next) {
			node.value = (next ?? placeholder()) as never;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			MIRROR_BINDINGS.delete(material);
			mirrorBindings.delete(binding);
			material.setupEnvironment = previousSetup;
			material.envNode = previousEnvNode;
			environment.dispose();
			material.needsUpdate = true;
		},
	};
	MIRROR_BINDINGS.set(material, binding);
	mirrorBindings.add(binding);
	return binding;
}

export type PaneReceiver = {
	readonly mesh: Mesh;
	readonly binding: PaneBinding;
	readonly plane: Plane;
	readonly area: number;
};

export type MirrorReceiver = {
	readonly mesh: Mesh;
	readonly binding: MirrorBinding;
	readonly plane: Plane;
	readonly area: number;
};

export type OpticalReceivers = {
	readonly panes: readonly PaneReceiver[];
	readonly mirror: MirrorReceiver | null;
	/** Qualified surfaces this frame cannot draw exactly; never silent. */
	readonly unsupported: readonly string[];
};

export type OpticalFrameStats = {
	readonly panes: number;
	readonly reflectedPanes: number;
	readonly mirror: boolean;
	/** World passes this stage added, including the one background resolve. */
	readonly passes: number;
	readonly backgroundBytes: number;
	readonly reflectionBytes: number;
	readonly size: readonly [number, number] | null;
	readonly unsupported: readonly string[];
};

export type FrameOptics = {
	/** Resolve the sources the World draw samples. Returns true when it ran. */
	prepare(scene: Object3D, camera: Camera, inkLayer: number | null): boolean;
	stats(): OpticalFrameStats;
	/** The receivers of the last prepared frame, for witnesses and diagnostics. */
	receivers(): OpticalReceivers | null;
	/**
	 * The last frame's resolved sources. Qualification reads them directly so it
	 * can prove a pane transmits the actual background and a mirror the actual
	 * reflected view, rather than a re-render the probe made itself.
	 */
	sources(): { readonly background: RenderTarget | null; readonly reflections: readonly RenderTarget[] };
	dispose(): void;
};

function geometryPlane(mesh: Mesh): { plane: Plane; area: number } | null {
	const geometry = mesh.geometry;
	const position = geometry.getAttribute('position');
	if (!position) return null;
	const index = geometry.getIndex();
	const matrix = mesh.matrixWorld;
	const points: number[] = new Array(position.count * 3);
	for (let vertex = 0; vertex < position.count; vertex += 1) {
		const x = position.getX(vertex);
		const y = position.getY(vertex);
		const z = position.getZ(vertex);
		const e = matrix.elements;
		points[vertex * 3] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
		points[vertex * 3 + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
		points[vertex * 3 + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
	}
	const triangles: number[] = [];
	const count = index ? index.count : position.count;
	for (let i = 0; i + 2 < count; i += 3) {
		triangles.push(
			index ? index.getX(i) : i,
			index ? index.getX(i + 1) : i + 1,
			index ? index.getX(i + 2) : i + 2,
		);
	}
	const fit = fitPlanarMirror(points, triangles);
	return fit === null ? null : { plane: fit.plane, area: fit.area };
}

/**
 * Collect this frame's qualified receivers from the actual scene graph.
 *
 * A receiver is a visible mesh whose material carries the store's pane binding,
 * or a visible single-material metal at or below the mirror roughness floor. A
 * mirror must be planar in its **evaluated** world triangles; a bent or folded
 * candidate is reported and falls back to its material's local reflection.
 */
export function discoverOpticalReceivers(root: Object3D, camera: Camera): OpticalReceivers {
	const panes: PaneReceiver[] = [];
	const mirrors: { mesh: Mesh; material: MeshStandardNodeMaterial; plane: Plane; area: number }[] =
		[];
	const unsupported: string[] = [];
	root.traverseVisible((object) => {
		if (!(object instanceof Mesh)) return;
		if (Array.isArray(object.material)) {
			if (object.material.some((material) => paneBindingOf(material) !== null))
				unsupported.push(`multi-material-pane:${object.uuid}`);
			return;
		}
		const material = object.material as Material;
		const pane = paneBindingOf(material);
		if (pane) {
			// A qualified sheet's shadow is D1's transmitted segment, never an
			// opaque raster shadow: casting one would darken a room the sheet only
			// filters.
			object.castShadow = false;
			const fitted = geometryPlane(object);
			if (fitted === null) {
				unsupported.push(`nonplanar-pane:${object.uuid}`);
				return;
			}
			const oriented = orientToward(fitted.plane, camera.position.toArray() as Vec3);
			if (oriented === null) {
				unsupported.push(`edge-on-pane:${object.uuid}`);
				return;
			}
			panes.push({ mesh: object, binding: pane, plane: oriented, area: fitted.area });
			return;
		}
		if (!(material instanceof MeshStandardNodeMaterial)) return;
		const metalness = typeof material.metalness === 'number' ? material.metalness : 0;
		const roughness = typeof material.roughness === 'number' ? material.roughness : 1;
		if (metalness < MIRROR_MIN_METALNESS || roughness > MIRROR_MAX_ROUGHNESS) return;
		if (material.transparent || material.wireframe) return;
		const fitted = geometryPlane(object);
		if (fitted === null) {
			unsupported.push(`nonplanar-mirror:${object.uuid}`);
			return;
		}
		const oriented = orientToward(fitted.plane, camera.position.toArray() as Vec3);
		if (oriented === null) return;
		mirrors.push({ mesh: object, material, plane: oriented, area: fitted.area });
	});
	panes.sort((a, b) => b.area - a.area);
	mirrors.sort((a, b) => b.area - a.area);
	// A single dominant planar mirror owns the deterministic pass. Every other
	// polished metal keeps the local reflection its material already carries.
	const dominant = mirrors[0] ?? null;
	const mirror = dominant ? attachMirrorRadiance(dominant.material) : null;
	if (dominant && mirror === null)
		unsupported.push(`unqualified-mirror-material:${dominant.mesh.uuid}`);
	return {
		panes,
		mirror: dominant && mirror ? { ...dominant, binding: mirror } : null,
		unsupported,
	};
}

/** Keeps the oblique near plane just behind the mirror, away from z-fighting. */
const CLIP_BIAS = 1e-5;

type Target = { target: RenderTarget; size: [number, number] };

function makeTarget(width: number, height: number): Target {
	const target = new RenderTarget(width, height, {
		type: HalfFloatType,
		format: RGBAFormat,
		// A depth buffer is not optional: these passes draw ordinary scene
		// geometry, and without it a farther opaque object drawn after a nearer
		// one overwrites it (the background would lose near occluders).
		depthBuffer: true,
		stencilBuffer: false,
		generateMipmaps: false,
		minFilter: LinearFilter,
		magFilter: LinearFilter,
	});
	return { target, size: [width, height] };
}

function poseOf(camera: Camera): CameraPose | null {
	const forward = camera.getWorldDirection(new Vector3());
	const up = camera.up
		.clone()
		.applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
	const forwardArray: Vec3 = [forward.x, forward.y, forward.z];
	const upArray: Vec3 = [up.x, up.y, up.z];
	const forwardLength = Math.hypot(...forwardArray);
	const upLength = Math.hypot(...upArray);
	if (!(forwardLength > 0) || !(upLength > 0)) return null;
	return {
		position: camera.position.toArray() as Vec3,
		forward: forwardArray.map((value) => value / forwardLength) as Vec3,
		up: upArray.map((value) => value / upLength) as Vec3,
	};
}

/** The renderer's depth/NDC convention, which the pass camera must match. */
type ProjectionConvention = {
	readonly coordinateSystem: PerspectiveCamera['coordinateSystem'];
	readonly reversedDepth: boolean;
};

function virtualCamera(
	camera: Camera,
	plane: Plane,
	convention: ProjectionConvention,
): Camera | null {
	const pose = poseOf(camera);
	if (!pose) return null;
	const reflected = reflectCamera(plane, pose);
	if (!reflected) return null;
	const near = 'near' in camera ? (camera as PerspectiveCamera).near : 0.1;
	if (!mirrorCameraUsable(plane, pose, near)) return null;
	const clone = camera.clone() as Camera;
	clone.position.set(...reflected.position);
	clone.up.set(...reflected.up);
	clone.lookAt(
		reflected.position[0] + reflected.forward[0],
		reflected.position[1] + reflected.forward[1],
		reflected.position[2] + reflected.forward[2],
	);
	clone.matrixWorldAutoUpdate = true;
	clone.updateMatrixWorld(true);
	// The pass must use the renderer's own NDC and depth convention. The real
	// camera's cached projection may still carry the previous one, because the
	// renderer updates it at the start of its next draw.
	const perspectiveClone = clone as PerspectiveCamera;
	perspectiveClone.coordinateSystem = convention.coordinateSystem;
	// `reversedDepth` is read-only; the renderer sets the backing flag itself.
	(perspectiveClone as unknown as { _reversedDepth: boolean })._reversedDepth =
		convention.reversedDepth;
	perspectiveClone.updateProjectionMatrix();
	// Clip the reflected view at the receiver plane with an oblique near plane
	// (Lengyel). Material clip planes would need a pipeline rebuild inside the
	// frame and would apply to shared materials; the projection change touches
	// only this pass. The derivation reads the projection's own near/far NDC
	// values instead of assuming the OpenGL convention, so it is exact on the
	// WebGPU [0, 1] range, the WebGL [-1, 1] range and reversed depth alike.
	if (perspectiveClone.isPerspectiveCamera) {
		// Transform the plane as a plane, not as a point: a rigid transform moves
		// the constant when the plane does not pass through the origin.
		const viewPlane = new ThreePlane(
			new Vector3(plane.normal[0], plane.normal[1], plane.normal[2]),
			plane.constant,
		).applyMatrix4(clone.matrixWorldInverse);
		const clip = new Vector4(
			viewPlane.normal.x,
			viewPlane.normal.y,
			viewPlane.normal.z,
			viewPlane.constant,
		);
		const projection = perspectiveClone.projectionMatrix.clone();
		const elements = projection.elements;
		const nearPlane = perspectiveClone.near;
		const farPlane = perspectiveClone.far;
		const nearNdc = (elements[10]! * -nearPlane + elements[14]!) / nearPlane;
		const farNdc = (elements[10]! * -farPlane + elements[14]!) / farPlane;
		// C·p at the far-plane centre; the plane itself is C·p = 0.
		const farTerm = clip.z * -farPlane + clip.w;
		const scale = ((farNdc - nearNdc) * farPlane) / farTerm;
		if (!Number.isFinite(scale) || scale === 0) return null;
		elements[2] = clip.x * scale;
		elements[6] = clip.y * scale;
		elements[10] = clip.z * scale - nearNdc;
		elements[14] = clip.w * scale;
		// A hair behind the mirror, so the receiver itself does not z-fight.
		elements[10]! -= CLIP_BIAS;
		clone.projectionMatrix.copy(projection);
		clone.projectionMatrixInverse.copy(projection).invert();
	} else {
		clone.projectionMatrix.copy(perspectiveClone.projectionMatrix);
		clone.projectionMatrixInverse.copy(perspectiveClone.projectionMatrixInverse);
	}
	return clone;
}

export function createFrameOptics(options: {
	readonly renderer: WebGPURenderer;
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
}): FrameOptics {
	const { renderer, rawRender } = options;
	let background: Target | null = null;
	const reflections = new Map<string, Target>();
	let stats: OpticalFrameStats = {
		panes: 0,
		reflectedPanes: 0,
		mirror: false,
		passes: 0,
		backgroundBytes: 0,
		reflectionBytes: 0,
		size: null,
		unsupported: [],
	};
	let lastReceivers: OpticalReceivers | null = null;
	let disposed = false;

	function ensureBackground(width: number, height: number): Target {
		if (background === null || background.size[0] !== width || background.size[1] !== height) {
			background?.target.dispose();
			background = makeTarget(width, height);
		}
		return background;
	}

	function reflectionTarget(key: string, width: number, height: number): Target {
		const existing = reflections.get(key);
		if (existing && existing.size[0] === width && existing.size[1] === height) return existing;
		existing?.target.dispose();
		const created = makeTarget(width, height);
		reflections.set(key, created);
		return created;
	}

	/**
	 * One secondary pass into `target`, from `view`, with receivers hidden, the
	 * ink layer excluded and `clip` keeping the world in front of a plane.
	 *
	 * The renderer state this pass touches is restored before returning: target,
	 * tone mapping, global clip planes and the camera's layer mask.
	 */
	function renderView(
		scene: Object3D,
		camera: Camera,
		view: Camera,
		target: Target,
		receivers: OpticalReceivers,
		inkLayer: number | null,
		signal: { passes: number },
	): boolean {
		const previousTarget = renderer.getRenderTarget();
		const previousTone = renderer.toneMapping;
		const previousAutoClear = renderer.autoClear;
		const mask = camera.layers.mask;
		const hidden: Object3D[] = [];
		for (const pane of receivers.panes) if (pane.mesh.visible) hidden.push(pane.mesh);
		if (receivers.mirror && receivers.mirror.mesh.visible) hidden.push(receivers.mirror.mesh);
		const wasVisible = hidden.map((object) => object.visible);
		try {
			for (const object of hidden) object.visible = false;
			if (inkLayer !== null) camera.layers.mask = mask & ~(1 << inkLayer);
			renderer.setRenderTarget(target.target);
			renderer.toneMapping = NoToneMapping;
			renderer.autoClear = true;
			rawRender(scene, view);
			signal.passes += 1;
			return true;
		} finally {
			hidden.forEach((object, index) => {
				object.visible = wasVisible[index]!;
			});
			camera.layers.mask = mask;
			renderer.autoClear = previousAutoClear;
			renderer.toneMapping = previousTone;
			renderer.setRenderTarget(previousTarget);
		}
	}

	function prepare(scene: Object3D, camera: Camera, inkLayer: number | null): boolean {
		if (disposed) return false;
		const receivers = discoverOpticalReceivers(scene, camera);
		lastReceivers = receivers;
		if (receivers.panes.length === 0 && receivers.mirror === null) {
			stats = { ...stats, panes: 0, reflectedPanes: 0, mirror: false, passes: 0, unsupported: receivers.unsupported };
			return false;
		}
		const buffer = renderer.getDrawingBufferSize(new Vector2());
		const width = Math.max(1, Math.round(buffer.x));
		const height = Math.max(1, Math.round(buffer.y));
		const signal = { passes: 0 };
		const unsupported = [...receivers.unsupported];

		// Reflected secondary views first. Each is bound to one receiver; a pane
		// beyond the cap keeps its qualified transmission and reports the reduced
		// reflection instead of borrowing another plane's image.
		let reflectedPanes = 0;
		const convention: ProjectionConvention = {
			coordinateSystem: (
				renderer as unknown as {
					coordinateSystem: PerspectiveCamera['coordinateSystem'];
				}
			).coordinateSystem,
			reversedDepth: (renderer as unknown as { reversedDepthBuffer: boolean }).reversedDepthBuffer,
		};
		if (receivers.mirror) {
			const view = virtualCamera(camera, receivers.mirror.plane, convention);
			if (view === null) {
				unsupported.push('mirror-near-clip');
			} else {
				const target = reflectionTarget('mirror', width, height);
				renderView(scene, camera, view, target, receivers, inkLayer, signal);
				receivers.mirror.binding.setSource(target.target.texture);
			}
		}
		for (const pane of receivers.panes) {
			if (reflectedPanes >= MAX_PANE_REFLECTIONS) {
				unsupported.push(`reflection-unavailable:${pane.mesh.uuid}`);
				continue;
			}
			const view = virtualCamera(camera, pane.plane, convention);
			if (view === null) {
				unsupported.push(`pane-reflection-near-clip:${pane.mesh.uuid}`);
				continue;
			}
			const target = reflectionTarget(`pane:${pane.mesh.uuid}`, width, height);
			renderView(scene, camera, view, target, receivers, inkLayer, signal);
			reflectedPanes += 1;
		}

		// One background resolve for every pane, from the primary camera.
		const resolved = ensureBackground(width, height);
		renderView(scene, camera, camera, resolved, receivers, inkLayer, signal);
		const resolution = new Vector2(width, height);
		for (const pane of receivers.panes) {
			const reflection = reflections.get(`pane:${pane.mesh.uuid}`);
			pane.binding.setSources(
				resolved.target.texture,
				reflection?.target.texture ?? null,
				resolution,
			);
		}

		const reflectionBytes = [...reflections.values()].reduce(
			(total, item) => total + item.target.width * item.target.height * 8,
			0,
		);
		stats = {
			panes: receivers.panes.length,
			reflectedPanes,
			mirror: receivers.mirror !== null,
			passes: signal.passes,
			// Colour bytes only; each target also owns a depth buffer.
			backgroundBytes: width * height * 8,
			reflectionBytes,
			size: [width, height],
			unsupported,
		};
		return true;
	}

	return {
		prepare,
		stats: () => stats,
		receivers: () => lastReceivers,
		sources: () => ({
			background: background?.target ?? null,
			reflections: [...reflections.values()].map((item) => item.target),
		}),
		dispose() {
			if (disposed) return;
			disposed = true;
			background?.target.dispose();
			for (const item of reflections.values()) item.target.dispose();
			reflections.clear();
			for (const binding of paneBindings) binding.dispose();
			for (const binding of mirrorBindings) binding.dispose();
			background = null;
		},
	};
}
