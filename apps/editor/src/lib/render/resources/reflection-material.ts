import {
	CubeReflectionMapping,
	CubeTexture,
	DataTexture,
	FloatType,
	LinearSRGBColorSpace,
	RGBAFormat,
	type Material,
	type Texture,
} from 'three';
import {
	cameraPosition,
	dot,
	float,
	metalness,
	min,
	mix,
	normalWorld,
	pmremTexture,
	positionWorld,
	roughness,
	smoothstep,
	step,
	uniform,
	vec3,
} from 'three/tsl';
import {
	LightingNode,
	MeshStandardNodeMaterial,
	MeshPhysicalNodeMaterial,
	StandardNodeLibrary,
} from 'three/webgpu';
import type { MaterialDescriptor } from './material-descriptor';
import type { ReflectionBinding, ReflectionPlacement } from './reflection-store';

export const WORLD_METAL_REFLECTION_INTENSITY = 0.45;
const nodeLibrary = new StandardNodeLibrary();

export function reflectiveMetal(
	material: Material,
): material is MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
	return (
		(material.type === 'MeshStandardMaterial' ||
			material.type === 'MeshPhysicalMaterial' ||
			material instanceof MeshStandardNodeMaterial) &&
		'metalness' in material &&
		typeof material.metalness === 'number' &&
		material.metalness >= 0.5
	);
}

export function prepareReflectionMaterial(material: Material) {
	if (material instanceof MeshStandardNodeMaterial) return material;
	const nodeMaterial = nodeLibrary.fromMaterial(material);
	if (!(nodeMaterial instanceof MeshStandardNodeMaterial)) return null;
	return nodeMaterial;
}

/** r187's local environment node applies both radiance and irradiance at this intensity. */
export function bindReflectionMaterial(
	material: MeshStandardNodeMaterial,
	binding: ReflectionBinding,
) {
	const previous = material.envNode;
	const previousIntensity = material.envMapIntensity;
	let node: ReturnType<typeof pmremTexture> | null = null;
	return binding.subscribe((installed) => {
		const texture = installed?.texture ?? null;
		if (texture === null) {
			if (node === null) return;
			material.envNode = previous;
			material.envMapIntensity = previousIntensity;
			material.needsUpdate = true;
			node = null;
		} else if (node === null) {
			node = pmremTexture(texture);
			material.envNode = node;
			material.envMapIntensity = WORLD_METAL_REFLECTION_INTENSITY;
			material.needsUpdate = true;
		} else {
			// A PMREM node adopts a new filtered cube as a value write; a rebuild
			// would recompile every receiver on every capture arrival.
			node.value = texture;
		}
	});
}

/**
 * LF3 receiver eligibility and the local material variant.
 *
 * The rules are plain numbers so the material store, the runtime receiver scan
 * and the inspection all reach the same answer without reading authored state.
 * The Local Reflection producer, not the display reproduction recipe, decides
 * that a receiver is eligible.
 */
export const LOCAL_DIELECTRIC_FULL_ROUGHNESS = 0.4;
export const LOCAL_DIELECTRIC_END_ROUGHNESS = 0.5;
export const LOCAL_METAL_MIN = 0.5;

export type LocalReflectionSurface = {
	readonly metalness: number;
	readonly roughness: number;
	/** A roughness map or sampled plan can cross the dielectric interval. */
	readonly roughnessMapped?: boolean;
	readonly wireframe?: boolean;
	readonly transparent?: boolean;
	readonly transmission?: number;
};

export type ReflectionAdmission = 'analytic' | 'local' | null;

/** The taper the shader applies to a resolved roughness. */
export function localDielectricWeight(roughness: number): number {
	if (!(roughness > LOCAL_DIELECTRIC_FULL_ROUGHNESS)) return 1;
	if (roughness >= LOCAL_DIELECTRIC_END_ROUGHNESS) return 0;
	const t =
		(roughness - LOCAL_DIELECTRIC_FULL_ROUGHNESS) /
		(LOCAL_DIELECTRIC_END_ROUGHNESS - LOCAL_DIELECTRIC_FULL_ROUGHNESS);
	// 1 − smoothstep(0.40, 0.50, r): the requested reversed smoothstep.
	return 1 - t * t * (3 - 2 * t);
}

export function admitsLocalReflection(surface: LocalReflectionSurface): boolean {
	if (surface.wireframe === true || surface.transparent === true) return false;
	if (surface.transmission !== undefined && surface.transmission > 0) return false;
	if (!Number.isFinite(surface.metalness) || !Number.isFinite(surface.roughness)) return false;
	if (surface.metalness >= LOCAL_METAL_MIN) return true;
	// A real roughness map can resolve to a polished value at some pixels, so the
	// shader's reversed smoothstep decides each of them. A sampled finish without
	// a roughness entry is not mapped: its scalar is the value, and it must be
	// inside the interval itself.
	if (surface.roughnessMapped === true) return true;
	return surface.roughness < LOCAL_DIELECTRIC_END_ROUGHNESS;
}

export function reflectionAdmission(
	kind: 'analytic' | 'local' | null | undefined,
	surface: LocalReflectionSurface | null,
): ReflectionAdmission {
	if (kind === null || kind === undefined || surface === null) return null;
	if (kind === 'analytic') {
		return surface.metalness >= LOCAL_METAL_MIN && surface.wireframe !== true ? 'analytic' : null;
	}
	return admitsLocalReflection(surface) ? 'local' : null;
}

/** The runtime surface an authored descriptor would shade with in the store. */
export function runtimeLocalSurface(
	descriptor: MaterialDescriptor,
	material: Material,
): LocalReflectionSurface | null {
	const scalar = material as Material & {
		metalness?: number;
		roughness?: number;
		roughnessMap?: Texture | null;
		roughnessNode?: unknown;
		wireframe?: boolean;
		transparent?: boolean;
		transmission?: number;
	};
	const mapped = (target: typeof scalar): boolean =>
		target.roughnessMap !== undefined && target.roughnessMap !== null
			? true
			: target.roughnessNode !== undefined && target.roughnessNode !== null;
	if (descriptor.kind === 'standard') {
		const sampled =
			descriptor.solidWood !== undefined ||
			descriptor.craftSurface !== undefined ||
			descriptor.finish?.entries.some((entry) => entry.role === 'roughness') === true;
		return {
			metalness: descriptor.metalness,
			roughness: descriptor.roughness,
			roughnessMapped:
				sampled ||
				(descriptor.textures !== undefined && descriptor.textures.roughnessMap !== undefined) ||
				mapped(scalar),
			wireframe: descriptor.wireframe === true,
			transparent: false,
			transmission: 0,
		};
	}
	if (descriptor.kind !== 'imported') return null;
	if (descriptor.remap !== undefined) {
		const remap = descriptor.remap;
		return {
			metalness: remap.metalness,
			roughness: remap.roughness,
			roughnessMapped:
				remap.solidWood !== undefined ||
				remap.craftSurface !== undefined ||
				remap.finish?.entries.some((entry) => entry.role === 'roughness') === true ||
				(remap.textures !== undefined && remap.textures.roughnessMap !== undefined) ||
				mapped(scalar),
			wireframe: descriptor.wireframe === true,
			transparent: scalar.transparent === true,
			// A remap constructs a fresh MeshStandardMaterial with no transmission.
			transmission: 0,
		};
	}
	if (typeof scalar.metalness !== 'number' || typeof scalar.roughness !== 'number') return null;
	return {
		metalness: scalar.metalness,
		roughness: scalar.roughness,
		roughnessMapped: mapped(scalar),
		wireframe: descriptor.wireframe === true,
		transparent: scalar.transparent === true,
		transmission: scalar.transmission ?? 0,
	};
}

const EPSILON = 1e-4;

/**
 * Shader-side capture mute. One uniform is shared by every local material, so a
 * capture pass costs one write and no shader rebuild: the receiver stays visible
 * with its local reflection input muted, and no cube face can brighten itself.
 */
const captureMute = uniform(1);
/**
 * DEV evidence: keep the local cube and its weight, but sample it along the raw
 * reflected direction. The difference against the projected reading is the box
 * correction alone, with no resource or material change.
 */
const captureProjection = uniform(1);

export function setLocalProjectionEnabled(enabled: boolean): void {
	captureProjection.value = enabled ? 1 : 0;
}

let captureMuteDepth = 0;

/**
 * Mute every local material's radiance for one capture draw. Returns the restore
 * write; nested scopes keep the mute until the outermost restore.
 */
export function muteLocalReflectionForCapture(): () => void {
	captureMuteDepth += 1;
	captureMute.value = 0;
	let restored = false;
	return () => {
		if (restored) return;
		restored = true;
		captureMuteDepth = Math.max(0, captureMuteDepth - 1);
		if (captureMuteDepth === 0) captureMute.value = 1;
	};
}

/**
 * A valid, black PMREM-shaped cube. The material samples one from the start so
 * the shader compiles before any product exists; the first install replaces its
 * value on the node, which is a texture write rather than a material rebuild.
 */
function placeholderPmrem(): CubeTexture {
	const face = () => new DataTexture(new Float32Array([0, 0, 0, 1]), 1, 1, RGBAFormat, FloatType);
	const texture = new CubeTexture([face(), face(), face(), face(), face(), face()]);
	texture.mapping = CubeReflectionMapping;
	texture.colorSpace = LinearSRGBColorSpace;
	(texture as unknown as { mipmaps: { width: number; height: number }[] }).mipmaps = [
		{ width: 1, height: 1 },
	];
	texture.isPMREMTexture = true;
	texture.pmremVersion = 0;
	return texture;
}

type TslNode = any;

/**
 * The resolved-roughness specular weight. A metal keeps 1; a dielectric's weight
 * is 1 below 0.40 and falls through a reversed smoothstep to 0 at 0.50.
 */
export function localSpecularWeight(
	resolvedMetalness: TslNode,
	resolvedRoughness: TslNode,
): TslNode {
	const taper = float(1).sub(
		smoothstep(LOCAL_DIELECTRIC_FULL_ROUGHNESS, LOCAL_DIELECTRIC_END_ROUGHNESS, resolvedRoughness),
	);
	return mix(taper, float(1), step(0.5, resolvedMetalness));
}

/**
 * The reflected view direction in world space, including the material's normal
 * map, and the box-projected direction the captured cube is sampled along.
 */
function localDirectionNode(
	placement: {
		readonly center: TslNode;
		readonly half: TslNode;
		readonly axisX: TslNode;
		readonly axisZ: TslNode;
		readonly origin: TslNode;
	},
	active: TslNode,
): TslNode {
	const rel = positionWorld.sub(placement.center);
	const localPoint = vec3(dot(rel, placement.axisX), rel.y, dot(rel, placement.axisZ));
	const toCamera = cameraPosition.sub(positionWorld).normalize();
	const reflected = toCamera.negate().reflect(normalWorld);
	const localDirection = vec3(
		dot(reflected, placement.axisX),
		reflected.y,
		dot(reflected, placement.axisZ),
	);
	// `+1` for a positive or zero component, `-1` for a negative one.
	const sign = step(0, localDirection).mul(2).sub(1);
	const face = placement.half.mul(sign);
	// A parallel component is deliberately unbounded: its clamped denominator
	// makes its distance enormous, so the nearest non-parallel face wins.
	const safe = localDirection.abs().max(EPSILON).mul(sign);
	const distances = face.sub(localPoint).div(safe);
	const t = min(distances.x, min(distances.y, distances.z)).max(float(0));
	const exitLocal = localPoint.add(localDirection.mul(t));
	// `exitLocal` is relative to the Room centre along room-local axes, and the
	// `origin` uniform is stored in that same frame by `apply` below. Subtracting
	// the world centre here again would offset the sample by the Room centre and
	// destroy the projected correspondence the CPU twin tests.
	const offset = exitLocal.sub(placement.origin);
	const projected = placement.axisX
		.mul(offset.x)
		.add(vec3(0, offset.y, 0))
		.add(placement.axisZ.mul(offset.z))
		.normalize();
	// The fallback branch has no box: sample the analytic field along the raw
	// reflected direction. `select` evaluates both sides, so the projection
	// above needs no branch and the cost is one extra direction build.
	return mix(reflected, projected, active.mul(captureProjection));
}

/** Add exactly the local radiance term; no map-derived irradiance is introduced. */
class LocalEnvironmentNode extends LightingNode {
	constructor(
		private readonly radiance: TslNode,
		private readonly share: TslNode,
	) {
		super();
	}

	setup(builder: any) {
		builder.context.radiance.addAssign(this.radiance);
		// Who lights the surface adds what this leaves out of its reflection.
		builder.context.localReflectionShare = this.share;
		return null;
	}
}

export type LocalReflectionMaterial = {
	readonly material: MeshStandardNodeMaterial;
	readonly dispose: () => void;
};

/**
 * Turn an already-resolved standard node material into the local receiver variant.
 * The uniforms are written in place when a new product installs on the same
 * binding, so a moved receiver, an accepted edit or a new filtered cube updates
 * a uniform and a texture reference — never a material rebuild.
 */
export function prepareLocalReflectionMaterial(
	material: MeshStandardNodeMaterial,
	binding: ReflectionBinding,
): LocalReflectionMaterial | null {
	const center = uniform(vec3(0, 0, 0));
	const half = uniform(vec3(0.5, 0.5, 0.5));
	const axisX = uniform(vec3(1, 0, 0));
	const axisZ = uniform(vec3(0, 0, 1));
	const origin = uniform(vec3(0, 0, 0));
	const active = uniform(0);
	const placeholder = placeholderPmrem();
	const direction = localDirectionNode({ center, half, axisX, axisZ, origin }, active);
	const pmrem = pmremTexture(placeholder, direction, roughness);
	const weight = localSpecularWeight(metalness, roughness);
	const fallbackWeight = mix(
		float(0),
		float(WORLD_METAL_REFLECTION_INTENSITY),
		step(0.5, metalness),
	);
	// The capture mute multiplies both branches: the analytic P5 fallback and
	// the local radiance are each excluded from a capture face. Muting only the
	// local weight would let the fallback field brighten its own cube.
	const environment = new LocalEnvironmentNode(
		pmrem.mul(mix(fallbackWeight, weight, active)).mul(captureMute),
		weight.mul(active).mul(captureMute),
	);
	const previousSetup = material.setupEnvironment;
	const previousEnvNode = material.envNode;
	const previousEnvIntensity = material.envMapIntensity;
	material.envNode = null;
	material.envMapIntensity = 1;
	material.setupEnvironment = () => environment as never;

	const apply = (placement: ReflectionPlacement | null, installed: Texture | null): void => {
		// The PMREMNode holds the filtered cube itself; assigning its value adopts
		// the new mip chain on the next update without rebuilding the shader.
		if (installed !== null) pmrem.value = installed;
		if (placement === null) {
			active.value = 0;
			return;
		}
		const box = placement.box;
		center.value.set(box.center[0], box.center[1], box.center[2]);
		half.value.set(box.halfExtents[0], box.halfExtents[1], box.halfExtents[2]);
		axisX.value.set(box.axisX[0], 0, box.axisX[1]);
		axisZ.value.set(box.axisZ[0], 0, box.axisZ[1]);
		// Room-local origin relative to the box centre, the frame `exitLocal` uses.
		const ox = placement.origin[0] - box.center[0];
		const oy = placement.origin[1] - box.center[1];
		const oz = placement.origin[2] - box.center[2];
		origin.value.set(
			ox * box.axisX[0] + oz * box.axisX[1],
			oy,
			ox * box.axisZ[0] + oz * box.axisZ[1],
		);
		active.value = 1;
	};

	const unsubscribe = binding.subscribe((installed) => {
		apply(installed === null ? null : (installed.local ?? null), installed?.texture ?? null);
	});

	let disposed = false;
	return {
		material,
		dispose() {
			if (disposed) return;
			disposed = true;
			unsubscribe();
			for (const face of placeholder.image as DataTexture[]) {
				face.dispose();
			}
			placeholder.dispose();
			material.setupEnvironment = previousSetup;
			material.envNode = previousEnvNode;
			material.envMapIntensity = previousEnvIntensity;
			environment.dispose();
		},
	};
}
