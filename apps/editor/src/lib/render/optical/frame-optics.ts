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
 * ## Recipes and occurrence bindings
 *
 * The material store owns one **recipe** per pane look. A recipe is immutable
 * appearance: sheet colour, roughness, the authored opaque fallback. It carries
 * no resolved texture and no receiver identity, so equal panes may share it.
 *
 * Every occurrence the stage adopts gets its own **binding material**, built by
 * the recipe with fresh uniforms. The binding material is the only object that
 * names a pane's background and reflected view. Consequently identical
 * materials on distinct panes show distinct sources, and disposing one Canvas
 * can never release another Canvas's bindings. The same split applies to the
 * mirror: the authored metal recipe stays untouched and the dominant mirror's
 * mesh draws a per-occurrence clone with the reflected radiance attached, so a
 * polished chair sharing the recipe keeps its ordinary response.
 *
 * Bindings are owned by this stage, keyed by mesh, and released here: restoring
 * the authored material, disposing the binding material and dropping its
 * targets. Ownership is per Canvas/generation, never module-global.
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
 * Admission is the shared, evaluated decision in `pane-admission.ts`. A refused
 * pane keeps its authored opaque response and reports the reason; it never
 * samples a placeholder. A qualified pane whose reflected view cannot be
 * resolved this frame (cap, near clip) also falls back to opaque rather than
 * showing a plausible-looking wrong reflection.
 *
 * Every pass uses the evaluated camera projection, the evaluated world triangles
 * and the existing renderer. There is no parallel renderer and no alternate
 * transport.
 */
import {
	DataTexture,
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
import { float, screenUV, texture, vec2, vec3 } from 'three/tsl';
import {
	LightingNode,
	MeshStandardNodeMaterial,
	type WebGPURenderer,
} from 'three/webgpu';
import {
	mirrorCameraUsable,
	orientToward,
	reflectCamera,
	type CameraPose,
	type Plane,
	type Vec3,
} from './mirror-geometry';
import { MIRROR_MAX_ROUGHNESS, MIRROR_MIN_METALNESS } from './mirror-geometry';
import { MAX_PANE_REFLECTIONS } from './sheet-optics';
import { prepareReflectionMaterial } from '../resources/reflection-material';
import {
	paneRecipeOf,
	paneSurfaceOf,
	type OpticalPaneSurface,
	type PaneOccurrenceMaterial,
} from '../resources/thin-pane-material';
import {
	evaluatePaneGeometry,
	findPaneOverlaps,
	projectedPaneOverlap,
	type PaneAdmission,
	type PaneQualified,
} from './pane-admission';
import { worldTriangles } from './pane-geometry';

type TslNode = any;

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

/**
 * Attach the reflected view to an occurrence clone of an authored metal
 * material. The authored material is never touched: direct light, roughness and
 * every other user of the recipe stay as authored.
 */
function attachMirrorRadiance(material: MeshStandardNodeMaterial): {
	setSource(texture: Texture | null): void;
	dispose(): void;
} {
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
	material.envNode = null;
	material.setupEnvironment = () => environment as never;
	material.needsUpdate = true;
	let disposed = false;
	return {
		setSource(next) {
			node.value = (next ?? placeholder()) as never;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			material.setupEnvironment = previousSetup;
			environment.dispose();
			material.needsUpdate = true;
		},
	};
}

export type PaneReceiver = {
	readonly mesh: Mesh;
	readonly surface: OpticalPaneSurface;
	/** The shared evaluated decision; refused panes stay opaque and labelled. */
	readonly admission: PaneAdmission;
	/** The camera-oriented plane, only for a qualified pane that is not edge-on. */
	readonly plane: Plane | null;
	readonly area: number;
};

export type MirrorReceiver = {
	readonly mesh: Mesh;
	/** The authored material, not the stage's occurrence clone. */
	readonly material: Material;
	readonly plane: Plane;
	readonly area: number;
};

export type OpticalReceivers = {
	/** Every visible pane candidate, admitted or refused. */
	readonly panes: readonly PaneReceiver[];
	readonly mirror: MirrorReceiver | null;
	/** Qualified surfaces this frame cannot draw exactly; never silent. */
	readonly unsupported: readonly string[];
};

export type OpticalFrameStats = {
	readonly panes: number;
	/** Panes whose optical response (background + reflection) is bound. */
	readonly admittedPanes: number;
	readonly reflectedPanes: number;
	/** Panes that keep their authored opaque response and a reported reason. */
	readonly fallbackPanes: number;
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
	sources(): {
		readonly background: RenderTarget | null;
		readonly reflections: readonly RenderTarget[];
		/** Each adopted pane's own reflected view, keyed by occurrence mesh. */
		readonly panes: readonly { readonly meshUuid: string; readonly reflection: RenderTarget | null }[];
	};
	dispose(): void;
};

/**
 * Collect this frame's receivers from the actual scene graph.
 *
 * A receiver is a visible mesh whose material carries a pane surface, or a
 * visible single-material metal at or below the mirror roughness floor. Both
 * are judged on their **evaluated** world triangles by the shared admission
 * module; two coplanar overlapping panes are both refused. The mirror is the
 * single largest qualified metal (the deterministic dominant mirror).
 */
export function discoverOpticalReceivers(root: Object3D, camera: Camera): OpticalReceivers {
	const candidates: {
		mesh: Mesh;
		surface: OpticalPaneSurface;
		admission: PaneAdmission;
	}[] = [];
	const mirrors: { mesh: Mesh; material: Material; plane: Plane; area: number }[] = [];
	const unsupported: string[] = [];
	const viewer = camera.position.toArray() as Vec3;
	root.traverseVisible((object) => {
		if (!(object instanceof Mesh)) return;
		if (Array.isArray(object.material)) {
			// A pane drawn as one group of a multi-material mesh has no single
			// occurrence surface for the stage to bind. The shared admission names
			// the same reason the producer emits, so V1 and D1 agree.
			if (object.material.some((material) => paneSurfaceOf(material) !== null))
				unsupported.push(`pane-multi-material:${object.uuid}`);
			return;
		}
		const material = object.material as Material;
		const surface = paneSurfaceOf(material);
		if (surface) {
			const world = worldTriangles(object);
			const admission = world
				? evaluatePaneGeometry(world.points, world.triangles)
				: ({ status: 'refused', reason: 'nonplanar' } as const);
			if (admission.status === 'refused')
				unsupported.push(`pane-${admission.reason}:${object.uuid}`);
			candidates.push({ mesh: object, surface, admission });
			return;
		}
		// The store builds Three's classic materials; the renderer maps them to its
		// node implementation. Read the authored metal parameters, then convert at
		// bind time with the same `prepareReflectionMaterial` the local reflection
		// path uses. Testing `instanceof MeshStandardNodeMaterial` here would skip
		// every store-built mirror, which is the production case.
		const metal = material as Material & {
			metalness?: number;
			roughness?: number;
			transparent?: boolean;
			wireframe?: boolean;
		};
		if (typeof metal.metalness !== 'number' || metal.metalness < MIRROR_MIN_METALNESS) return;
		if (typeof metal.roughness !== 'number' || metal.roughness > MIRROR_MAX_ROUGHNESS) return;
		if (metal.transparent || metal.wireframe) return;
		const world = worldTriangles(object);
		const admission = world
			? evaluatePaneGeometry(world.points, world.triangles)
			: ({ status: 'refused', reason: 'nonplanar' } as const);
		if (admission.status !== 'qualified') {
			unsupported.push(`nonplanar-mirror:${object.uuid}`);
			return;
		}
		const oriented = orientToward(
			{
				normal: [...admission.plane.normal] as Vec3,
				constant: admission.plane.constant,
			},
			viewer,
		);
		if (oriented === null) return;
		mirrors.push({ mesh: object, material, plane: oriented, area: admission.area });
	});

	// One authoritative overlap pass over the geometrically qualified panes.
	const qualified = candidates
		.map((candidate, index) => ({ candidate, index }))
		.filter(
			(entry) => entry.candidate.admission.status === 'qualified',
		) as { candidate: { admission: PaneQualified }; index: number }[];
	const overlaps = findPaneOverlaps(qualified.map((entry) => entry.candidate.admission));
	for (const [position, entry] of qualified.entries()) {
		if (!overlaps.has(position)) continue;
		candidates[entry.index]!.admission = { status: 'refused', reason: 'overlapping' };
		unsupported.push(`pane-overlapping:${candidates[entry.index]!.mesh.uuid}`);
	}

	// The primary camera sees one sheet per pixel. Two distinct-plane panes
	// whose projections overlap would hide the far pane's attenuation, so
	// playback refuses both: a labelled opaque fallback, never a silent
	// single-sheet transmission where V1 crosses two interfaces. G3 owns the
	// multi-interface path.
	camera.updateMatrixWorld();
	const viewProjection = camera.projectionMatrix
		.clone()
		.multiply(camera.matrixWorldInverse).elements;
	const projected = candidates
		.map((candidate, index) => ({ candidate, index }))
		.filter((entry) => entry.candidate.admission.status === 'qualified') as {
		candidate: { admission: PaneQualified };
		index: number;
	}[];
	for (let i = 0; i < projected.length; i += 1) {
		for (let j = i + 1; j < projected.length; j += 1) {
			const left = projected[i]!;
			const right = projected[j]!;
			if (
				!projectedPaneOverlap(
					viewProjection,
					left.candidate.admission,
					right.candidate.admission,
				)
			)
				continue;
			for (const entry of [left, right]) {
				if (candidates[entry.index]!.admission.status !== 'qualified') continue;
				candidates[entry.index]!.admission = { status: 'refused', reason: 'overlapping' };
				unsupported.push(`pane-overlapping-view:${candidates[entry.index]!.mesh.uuid}`);
			}
		}
	}

	const panes: PaneReceiver[] = candidates.map((candidate) => {
		if (candidate.admission.status !== 'qualified')
			return { ...candidate, plane: null, area: 0 };
		const oriented = orientToward(
			{
				normal: [...candidate.admission.plane.normal] as Vec3,
				constant: candidate.admission.plane.constant,
			},
			viewer,
		);
		if (oriented === null) {
			unsupported.push(`edge-on-pane:${candidate.mesh.uuid}`);
			return { ...candidate, plane: null, area: 0 };
		}
		return { ...candidate, plane: oriented, area: candidate.admission.area };
	});
	panes.sort((a, b) => b.area - a.area);
	mirrors.sort((a, b) => b.area - a.area);
	// A single dominant planar mirror owns the deterministic pass. Every other
	// polished metal keeps the local reflection its material already carries.
	const dominant = mirrors[0] ?? null;
	return {
		panes,
		mirror: dominant,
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
	// The secondary pass inherits the presenting camera's layers; the ink layer
	// is removed from the camera actually rendered in `renderView`.
	clone.layers.mask = camera.layers.mask;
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

/** The mirror's initial texel; a pane never samples it (its fallback is opaque). */
function placeholder(): Texture {
	const data = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
	data.needsUpdate = true;
	return data;
}

type PaneBinding = {
	readonly mesh: Mesh;
	readonly original: Material;
	readonly occurrence: PaneOccurrenceMaterial;
	readonly previousCastShadow: boolean;
};

type MirrorBinding = {
	readonly mesh: Mesh;
	readonly original: Material;
	readonly clone: MeshStandardNodeMaterial;
	readonly radiance: { setSource(texture: Texture | null): void; dispose(): void };
};

export function createFrameOptics(options: {
	readonly renderer: WebGPURenderer;
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
}): FrameOptics {
	const { renderer, rawRender } = options;
	let background: Target | null = null;
	const reflections = new Map<string, Target>();
	const paneBindings = new Map<Mesh, PaneBinding>();
	const mirrorBinding: { current: MirrorBinding | null } = { current: null };
	let stats: OpticalFrameStats = {
		panes: 0,
		admittedPanes: 0,
		reflectedPanes: 0,
		fallbackPanes: 0,
		mirror: false,
		passes: 0,
		backgroundBytes: 0,
		reflectionBytes: 0,
		size: null,
		unsupported: [],
	};
	let lastReceivers: OpticalReceivers | null = null;
	let disposed = false;

	function paneBindingFor(mesh: Mesh, surface: OpticalPaneSurface): PaneBinding | null {
		const existing = paneBindings.get(mesh);
		if (
			existing &&
			existing.occurrence.surface === surface &&
			(mesh.material === existing.occurrence.material ||
				mesh.material === existing.original)
		)
			return existing;
		if (existing) releasePane(existing);
		const authored = Array.isArray(mesh.material) ? null : (mesh.material as Material | null);
		if (!authored) return null;
		const recipe = paneRecipeOf(authored);
		if (!recipe) return null;
		const occurrence = recipe.instantiate();
		const previousCastShadow = mesh.castShadow;
		const binding: PaneBinding = {
			mesh,
			original: authored,
			occurrence,
			previousCastShadow,
		};
		mesh.material = occurrence.material;
		// A sheet's shadow is D1's transmitted segment, never an opaque raster
		// shadow: casting one would darken a room the sheet only filters.
		mesh.castShadow = false;
		paneBindings.set(mesh, binding);
		return binding;
	}

	function releasePane(binding: PaneBinding): void {
		const { mesh } = binding;
		if (mesh.material === binding.occurrence.material) mesh.material = binding.original;
		mesh.castShadow = binding.previousCastShadow;
		binding.occurrence.dispose();
		paneBindings.delete(mesh);
	}

	function releaseMirror(): void {
		const binding = mirrorBinding.current;
		if (!binding) return;
		mirrorBinding.current = null;
		if (binding.mesh.material === binding.clone) binding.mesh.material = binding.original;
		binding.radiance.dispose();
		binding.clone.dispose();
	}

	function bindMirror(receiver: MirrorReceiver): MirrorBinding | null {
		const existing = mirrorBinding.current;
		if (
			existing &&
			existing.mesh === receiver.mesh &&
			(existing.mesh.material === existing.clone || existing.mesh.material === existing.original)
		)
			return existing;
		releaseMirror();
		// The authored recipe stays shared and untouched. The occurrence draws a
		// node clone, so a polished chair using the same recipe keeps its own
		// response. A classic store material is converted by the same helper the
		// local-reflection path uses; the conversion is a fresh material, so it is
		// already this occurrence's clone.
		const node = prepareReflectionMaterial(receiver.material);
		if (node === null) return null;
		const clone = node === receiver.material ? node.clone() : node;
		clone.name = `${receiver.material.name || 'mirror'}.occurrence`;
		const binding: MirrorBinding = {
			mesh: receiver.mesh,
			original: receiver.material,
			clone,
			radiance: attachMirrorRadiance(clone),
		};
		receiver.mesh.material = clone;
		mirrorBinding.current = binding;
		return binding;
	}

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
	 * One secondary pass into `target`, from `view`, with every receiver hidden,
	 * the ink layer excluded and `clip` keeping the world in front of a plane.
	 *
	 * The renderer state this pass touches is restored before returning: target,
	 * tone mapping, global clip planes and the camera's layer mask.
	 */
	function renderView(
		scene: Object3D,
		view: Camera,
		target: Target,
		hidden: readonly Object3D[],
		inkLayer: number | null,
		signal: { passes: number },
	): boolean {
		const previousTarget = renderer.getRenderTarget();
		const previousTone = renderer.toneMapping;
		const previousAutoClear = renderer.autoClear;
		// The camera actually drawn owns the mask: a cloned secondary camera keeps
		// its own layers, so excluding ink on the presenting camera would not reach
		// the reflected view.
		const mask = view.layers.mask;
		const visible = hidden.filter((object) => object.visible);
		const wasVisible = visible.map((object) => object.visible);
		try {
			for (const object of visible) object.visible = false;
			if (inkLayer !== null) view.layers.mask = mask & ~(1 << inkLayer);
			renderer.setRenderTarget(target.target);
			renderer.toneMapping = NoToneMapping;
			renderer.autoClear = true;
			rawRender(scene, view);
			signal.passes += 1;
			return true;
		} finally {
			visible.forEach((object, index) => {
				object.visible = wasVisible[index]!;
			});
			view.layers.mask = mask;
			renderer.autoClear = previousAutoClear;
			renderer.toneMapping = previousTone;
			renderer.setRenderTarget(previousTarget);
		}
	}

	function prepare(scene: Object3D, camera: Camera, inkLayer: number | null): boolean {
		if (disposed) return false;
		const receivers = discoverOpticalReceivers(scene, camera);
		lastReceivers = receivers;
		const unsupported = [...receivers.unsupported];
		const present = new Set(receivers.panes.map((pane) => pane.mesh));
		for (const [mesh, binding] of [...paneBindings])
			if (!present.has(mesh)) releasePane(binding);

		// Refused panes keep the authored opaque response: no binding, no target,
		// and the reason is already in `unsupported`.
		for (const pane of receivers.panes) {
			if (pane.admission.status === 'refused') continue;
			const binding = paneBindingFor(pane.mesh, pane.surface);
			if (!binding) unsupported.push(`unqualified-pane-material:${pane.mesh.uuid}`);
		}

		const buffer = renderer.getDrawingBufferSize(new Vector2());
		const width = Math.max(1, Math.round(buffer.x));
		const height = Math.max(1, Math.round(buffer.y));
		const signal = { passes: 0 };
		const used = new Set<string>();
		const convention: ProjectionConvention = {
			coordinateSystem: (
				renderer as unknown as {
					coordinateSystem: PerspectiveCamera['coordinateSystem'];
				}
			).coordinateSystem,
			reversedDepth: (renderer as unknown as { reversedDepthBuffer: boolean })
				.reversedDepthBuffer,
		};

		// The dominant mirror: one clone, one clipped pass. A mirror whose view is
		// unusable this frame releases the clone rather than sampling a stale or
		// placeholder image.
		const mirror = receivers.mirror;
		// Only an admitted pane's own optical draw is hidden in secondary views.
		// A refused pane keeps its authored opaque response everywhere, including
		// another receiver's resolved background and the mirror image.
		const hidden: Object3D[] = receivers.panes
			.filter((pane) => pane.admission.status === 'qualified' && paneBindings.has(pane.mesh))
			.map((pane) => pane.mesh);
		if (mirror) hidden.push(mirror.mesh);
		if (mirror) {
			const binding = bindMirror(mirror);
			const view = binding ? virtualCamera(camera, mirror.plane, convention) : null;
			if (!binding) {
				unsupported.push(`unqualified-mirror-material:${mirror.mesh.uuid}`);
			} else if (view === null) {
				releaseMirror();
				unsupported.push('mirror-near-clip');
			} else {
				const target = reflectionTarget(`mirror:${mirror.mesh.uuid}`, width, height);
				used.add(`mirror:${mirror.mesh.uuid}`);
				renderView(scene, view, target, hidden, inkLayer, signal);
				binding.radiance.setSource(target.target.texture);
			}
		} else releaseMirror();

		// Reflected pane views first, each bound to its own occurrence. A pane
		// whose view cannot resolve falls back to opaque and reports why: it must
		// never borrow another pane's plane or show a placeholder.
		const admitted: PaneBinding[] = [];
		const pending = new Map<PaneBinding, Target>();
		let reflectedPanes = 0;
		for (const pane of receivers.panes) {
			if (pane.admission.status === 'refused' || pane.plane === null) continue;
			const binding = paneBindings.get(pane.mesh);
			if (!binding) continue;
			binding.occurrence.setInactive();
			if (reflectedPanes >= MAX_PANE_REFLECTIONS) {
				unsupported.push(`pane-reflection-cap:${pane.mesh.uuid}`);
				continue;
			}
			const view = virtualCamera(camera, pane.plane, convention);
			if (view === null) {
				unsupported.push(`pane-near-clip:${pane.mesh.uuid}`);
				continue;
			}
			const key = `pane:${pane.mesh.uuid}`;
			const target = reflectionTarget(key, width, height);
			used.add(key);
			renderView(scene, view, target, hidden, inkLayer, signal);
			pending.set(binding, target);
			admitted.push(binding);
			reflectedPanes += 1;
		}

		// One background resolve for every admitted pane, from the primary camera.
		let resolved: Target | null = null;
		if (admitted.length > 0) {
			resolved = ensureBackground(width, height);
			renderView(scene, camera, resolved, hidden, inkLayer, signal);
			const resolution = new Vector2(width, height);
			for (const binding of admitted) {
				const target = pending.get(binding)!;
				binding.occurrence.setSources(
					resolved.target.texture,
					target.target.texture,
					resolution,
				);
			}
		} else if (background !== null) {
			// No admitted pane needs a background this frame. Releasing it keeps
			// residency proportional to the work the frame actually did.
			background.target.dispose();
			background = null;
		}
		for (const binding of paneBindings.values())
			if (!admitted.includes(binding)) binding.occurrence.setInactive();

		// Release every target this frame did not use: a removed pane must not
		// leave a surface-sized float target resident.
		for (const [key, item] of [...reflections]) {
			if (used.has(key)) continue;
			item.target.dispose();
			reflections.delete(key);
		}

		const reflectionBytes = [...reflections.values()].reduce(
			(total, item) => total + item.target.width * item.target.height * 8,
			0,
		);
		stats = {
			panes: receivers.panes.length,
			admittedPanes: admitted.length,
			reflectedPanes,
			fallbackPanes: receivers.panes.length - admitted.length,
			mirror: mirror !== null && mirrorBinding.current !== null,
			passes: signal.passes,
			// Colour bytes only; each target also owns a depth buffer.
			backgroundBytes: resolved ? width * height * 8 : 0,
			reflectionBytes,
			size: [width, height],
			unsupported,
		};
		return signal.passes > 0;
	}

	return {
		prepare,
		stats: () => stats,
		receivers: () => lastReceivers,
		sources: () => ({
			background: background?.target ?? null,
			reflections: [...reflections.values()].map((item) => item.target),
			panes: [...paneBindings.values()].map((binding) => ({
				meshUuid: binding.mesh.uuid,
				reflection: reflections.get(`pane:${binding.mesh.uuid}`)?.target ?? null,
			})),
		}),
		dispose() {
			if (disposed) return;
			disposed = true;
			background?.target.dispose();
			background = null;
			for (const item of reflections.values()) item.target.dispose();
			reflections.clear();
			for (const binding of [...paneBindings.values()]) releasePane(binding);
			releaseMirror();
		},
	};
}
