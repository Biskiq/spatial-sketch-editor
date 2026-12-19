/**
 * G4 Stage 3c · W7 Cabinet fixture and real Stage 3a witness binding.
 *
 * The Cabinet reuses the real Stage 3a V1 floor/box receiver geometry and
 * materials as its two stepped receivers, then adds the editable curved glass
 * lens, mirror, thin wall, straight pane and foreground slat. The Stage 3a
 * witness provides the one retained readback/field/mesh/binding authority; no
 * second solver or synthetic field replaces it.
 */
import {
	BoxGeometry,
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	SphereGeometry,
	type Material,
	type Object3D,
} from 'three';
import type { DiffuseCausticIdentity } from '$lib/render/diffuse/engine-types';
import type { Rgb } from '$lib/render/diffuse/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { OpticalScene } from '$lib/render/optics/scene';
import { surfaceShading } from '$lib/render/transport/shading';
import {
	buildCausticPublication,
	type CausticPublication,
	type CausticPublicationCandidate,
} from '$lib/render/g4/publication';
import type {
	CausticBindingIdentity,
	CausticStageRequest,
} from '$lib/render/g4/publication-binding';
import { lambert } from '../diffuse/fixtures';
import { runStage3aV1PipelineWitness } from './stage-3a-v1-harness';

export const STAGE3C_EPOCH = {
	project: 'g4-3c',
	source: 1,
	assets: 0,
	acceptance: 1,
} as const;

export type Stage3cWitness = Awaited<ReturnType<typeof runStage3aV1PipelineWitness>>['witness'];

let witnessPromise: Promise<Stage3cWitness> | null = null;

export function loadStage3cWitness(): Promise<Stage3cWitness> {
	witnessPromise ??= runStage3aV1PipelineWitness().then((result) => result.witness);
	return witnessPromise;
}

export function witnessReflectance(
	witness: Stage3cWitness,
): Map<string, { readonly rho: Rgb; readonly labels?: readonly string[] }> {
	const table = new Map<
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] }
	>();
	for (const [id, entry] of witness.reflectance) {
		table.set(id, { rho: [entry.rho[0], entry.rho[1], entry.rho[2]] });
	}
	return table;
}

export function witnessCandidate(
	witness: Stage3cWitness,
	overrides: Partial<CausticPublicationCandidate> = {},
): CausticPublicationCandidate {
	return {
		readback: witness.readback,
		field: witness.field,
		mesh: witness.mesh,
		bindings: witness.bindings,
		uStore: null,
		...overrides,
	};
}

export const DEFAULT_CABINET_IDENTITY = {
	sceneRevision: 'cabinet-v1',
	dependencies: {
		lensPresent: true,
		roughness: 0.04,
		sizeM: 0.84,
		spectrumKey: 'rgb-d65',
	},
} as const;

export function witnessBindingIdentity(
	witness: Stage3cWitness,
	overrides: Partial<CausticBindingIdentity> = {},
): CausticBindingIdentity {
	return {
		sceneRevision: DEFAULT_CABINET_IDENTITY.sceneRevision,
		dependencies: { ...DEFAULT_CABINET_IDENTITY.dependencies },
		expected: witness.identity,
		reflectance: witnessReflectance(witness),
		...overrides,
	};
}

export function witnessStageRequest(
	witness: Stage3cWitness,
	overrides: {
		readonly candidate?: Partial<CausticPublicationCandidate>;
		readonly identity?: Partial<CausticBindingIdentity>;
	} = {},
): CausticStageRequest {
	return {
		candidate: witnessCandidate(witness, overrides.candidate),
		identity: witnessBindingIdentity(witness, overrides.identity),
	};
}

export function witnessPublication(
	witness: Stage3cWitness,
	overrides: {
		readonly candidate?: Partial<CausticPublicationCandidate>;
		readonly identity?: Partial<CausticBindingIdentity>;
		readonly view?: { readonly key: string; readonly width: number; readonly height: number };
	} = {},
): CausticPublication {
	const candidate = witnessCandidate(witness, overrides.candidate);
	const identity = witnessBindingIdentity(witness, overrides.identity);
	const view = overrides.view ?? { key: 'cabinet-view', width: 64, height: 48 };
	const outcome = buildCausticPublication(candidate, {
		...identity,
		surface: 'stage',
		viewKey: view.key,
		width: view.width,
		height: view.height,
	});
	if (!outcome.ok) throw new Error(`witness publication failed: ${outcome.reason}`);
	return outcome.publication;
}

export type CabinetState = {
	readonly lensPresent: boolean;
	readonly roughness: number;
	readonly sizeM: number;
	readonly spectrumKey: string;
	readonly sceneRevision: string;
};

export const CABINET_STATE: CabinetState = {
	lensPresent: true,
	roughness: 0.04,
	sizeM: 0.84,
	spectrumKey: 'rgb-d65',
	sceneRevision: 'cabinet-v1',
};

export function cabinetState(overrides: Partial<CabinetState> = {}): CabinetState {
	return { ...CABINET_STATE, ...overrides };
}

const SPECTRA: Record<string, [number, number, number]> = {
	'rgb-d65': [1, 1, 1],
	'rgb-d55': [1, 0.93, 0.84],
	'rgb-d75': [0.91, 0.96, 1],
};

function spectrumOf(key: string): [number, number, number] {
	return SPECTRA[key] ?? [1, 1, 1];
}

export type CabinetWorld = Awaited<ReturnType<typeof buildCabinetWorld>>;

function witnessMaterialUuid(witness: Stage3cWitness, path: string): string {
	const binding = witness.bindings.find((entry) => entry.path === path);
	if (!binding) throw new Error(`witness has no binding for ${path}`);
	const parsed = JSON.parse(binding.material) as unknown;
	if (!Array.isArray(parsed) || typeof parsed[0] !== 'string')
		throw new Error('witness binding material has no drawable id');
	return parsed[0];
}

export async function buildCabinetWorld(
	witness: Stage3cWitness,
	state: CabinetState = CABINET_STATE,
) {
	const floorMaterial = lambert(0.5);
	(floorMaterial as unknown as { uuid: string }).uuid = witnessMaterialUuid(witness, witness.bindings[0]!.path);
	const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
	floor.uuid = 'floor';
	floor.rotation.x = -Math.PI / 2;
	floor.name = 'cabinet-lower-receiver';
	registerOpticalEntity(floor, 'd1-fixture:0');
	const boxMaterial = lambert(0.7);
	const boxPath = witness.bindings.find((entry) => entry.path !== witness.bindings[0]!.path)?.path;
	if (!boxPath) throw new Error('witness has no upper receiver binding');
	(boxMaterial as unknown as { uuid: string }).uuid = witnessMaterialUuid(witness, boxPath);
	const box = new Mesh(new BoxGeometry(1, 1, 1), boxMaterial);
	box.uuid = 'box';
	registerOpticalEntity(box, 'd1-fixture:1');
	box.position.set(0, 0.5, 0);
	box.name = 'cabinet-upper-receiver';
	const wall = new Mesh(new BoxGeometry(2.4, 1.4, 0.05), lambert(0.55));
	wall.uuid = 'thin-wall';
	wall.position.set(0.2, 0.9, -1.7);
	wall.name = 'cabinet-thin-wall';
	const mirrorMaterial = new MeshStandardMaterial({
		color: 0xffffff,
		metalness: 1,
		roughness: 0.03,
		side: DoubleSide,
	});
	const mirror = new Mesh(new BoxGeometry(1.1, 0.9, 0.03), mirrorMaterial);
	mirror.uuid = 'mirror';
	mirror.position.set(1.3, 1.3, -1.1);
	mirror.rotation.set(0.5, 0, 0);
	mirror.name = 'cabinet-mirror';
	const pane = createThinPaneMaterial({
		colour: '#ffffff',
		roughness: Math.min(0.2, Math.max(0, state.roughness)),
	}).material;
	const straightPane = new Mesh(new PlaneGeometry(1.4, 1.4), pane);
	straightPane.uuid = 'straight-pane';
	straightPane.position.set(-1.3, 1.0, -0.35);
	straightPane.rotation.set(-Math.PI / 2, 0, 0);
	straightPane.name = 'cabinet-straight-pane';
	const slat = new Mesh(new BoxGeometry(0.12, 0.7, 0.1), lambert(0.12, DoubleSide));
	slat.uuid = 'foreground-slat';
	slat.position.set(-1.03, 1.45, -0.35);
	slat.name = 'cabinet-foreground-slat';

	const roots: Mesh[] = [floor, box, wall, mirror, straightPane, slat];
	let lens: Mesh | null = null;
	let lensMaterial: Material | null = null;
	if (state.lensPresent) {
		const transmittance = spectrumOf(state.spectrumKey);
		lensMaterial = createOpticalSolidMaterial({
			transmittance,
			distance: state.sizeM,
			refraction: { kind: 'constant', ior: 1.5 },
			roughness: state.roughness,
		});
		lens = new Mesh(new SphereGeometry(state.sizeM / 2, 24, 16), lensMaterial);
		lens.uuid = 'curved-lens';
		lens.position.set(1.35, state.sizeM / 2, 1.05);
		lens.name = 'cabinet-curved-glass';
		roots.unshift(lens);
	}

	const read = createOpticalCapture();
	const scene = new OpticalScene();
	const prepared = await read(roots, STAGE3C_EPOCH, null);
	const installed = scene.install(prepared.update);
	if (installed.status !== 'installed') throw new Error(JSON.stringify(installed));
	const entries: Object3D[] = roots;
	const shading = new Map<string, SurfaceShading>();
	for (const root of entries) {
		if (!(root instanceof Mesh)) continue;
		const materials = Array.isArray(root.material) ? root.material : [root.material];
		for (const material of materials) {
			const color = (material as Material & { color?: { r: number; g: number; b: number } })
				.color;
			const metalness = (material as Material & { metalness?: number }).metalness ?? 0;
			// The thin wall and foreground slat are geometric occluders in this
			// Cabinet fixture; only the floor and box carry Q receiver bindings.
			// Zero-reflectance occluder shading keeps every diffuse eye vertex a
			// covered receiver, so the positive Cabinet passes can qualify; the
			// explicit refused-path control still tests withholding.
			const occluder = material === wall.material || material === slat.material;
			const rho: Rgb =
				occluder || metalness >= 0.5 ? [0, 0, 0] : color ? [color.r, color.g, color.b] : [1, 1, 1];
			const surface = surfaceShading(material, rho);
			// MeshLambertMaterial has no specular layer; Stage 3b's Q response is
			// lambert-uncoupled, so its physical f0 is zero (not the default 0.04).
			shading.set(
				material.uuid,
				material.type === 'MeshLambertMaterial'
					? { ...surface, f0: [0, 0, 0], ...(surface.ior ? { ior: 0 } : {}) }
					: surface,
			);
		}
	}
	return {
		scene,
		roots,
		floor,
		box,
		wall,
		mirror,
		straightPane,
		slat,
		lens,
		shading: [...shading.entries()],
		state,
	};
}

export function cabinetCamera(
	kind:
		| 'primary'
		| 'pane'
		| 'mirror'
		| 'straight'
		| 'slat'
		| 'indirect'
		| 'diffuse-floor'
		| 'remote-bounce' = 'primary',
) {
	const camera = new PerspectiveCamera(38, 4 / 3, 0.05, 100);
	if (kind === 'diffuse-floor') {
		// Direct primary view of the diffuse floor caustic, not through glass or a mirror.
		camera.position.set(1.5, 1.0, -0.5);
		camera.lookAt(1.5, 0, -0.5);
	} else if (kind === 'remote-bounce') {
		// Straight-on view of the box right face: E_c^+ is zero throughout; only
		// the Stage 3a D1 caustic bounce contributes Q.
		camera.fov = 20;
		camera.position.set(2.0, 0.5, 0);
		camera.lookAt(0.5, 0.5, 0);
	} else if (kind === 'slat') {
		camera.position.set(-1.18, 1.82, -0.35);
		camera.lookAt(-1.18, 0, -0.35);
	} else if (kind === 'pane' || kind === 'straight') {
		camera.position.set(-1.3, 1.82, -0.35);
		camera.lookAt(-1.3, 0, -0.35);
	} else if (kind === 'mirror') {
		camera.position.set(1.3, 1.5, 1.9);
		camera.lookAt(1.3, 1.3, -1.1);
	} else if (kind === 'indirect') {
		camera.position.set(0.15, 1.25, 2.55);
		camera.lookAt(1.3, 1.15, -1.05);
	} else {
		camera.position.set(1.35, 1.75, 2.55);
		camera.lookAt(1.35, 0.3, 0.65);
	}
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();
	return camera;
}

export function traceViewOf(
	camera: PerspectiveCamera,
	key: string,
	width: number,
	height: number,
) {
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();
	return {
		key,
		width,
		height,
		inverseProjection: camera.projectionMatrixInverse.elements.slice(),
		world: camera.matrixWorld.elements.slice(),
	};
}

export function identitySignature(identity: DiffuseCausticIdentity): string {
	return [
		identity.snapshotKey,
		identity.partitionGeneration,
		identity.coverageRevision,
		identity.contactRevision,
		identity.basisKey,
	].join('|');
}

/**
 * Test closure fixture matching the tile shading table. It stands in for D1's
 * retained closure only so the host takes its D1-available branch; the zero
 * diffuse exitance is a controlled ordinary term, not a claimed solve.
 */
export function cabinetClosureSource(
	shading: readonly (readonly [string, SurfaceShading])[],
	options: { readonly mismatch?: boolean } = {},
) {
	const table = shading.map(([id, surface], index) => [
		id,
		{
			rho:
				options.mismatch && index === 0
					? [0.99, 0.99, 0.99]
					: [...surface.rho],
		},
	]);
	const reflectance = JSON.stringify(table);
	return () => ({
		closure: {
			patches: shading.length,
			radiance: () => [0, 0, 0] as [number, number, number],
		},
		reflectance,
	});
}
