/**
 * C1 · Rendered production lifecycle witness (WebGPU and WebGL2).
 *
 * The real F4 coordinator (Finish + Scene planners) drives one project through
 * material-frame assignment, a frame change, Finish overrides (and a refused
 * unsupported override), live Preview + Cancel, a Form geometry revision + exact
 * Undo, cold reopen (JSON → validate → admit), detached Preview (the visitor's
 * `composeColdReleaseBundle`), and My Objects Library transfer. Every state is
 * reconciled through the production `createSceneEntityRepresentation` with
 * production Material/Geometry stores (Walls through `resolveSceneSurfaceLook`
 * on the S1 Wall chart mesh), then read twice: FP32 linear (no tone mapping, no
 * output transfer) and the presented sRGB canvas under the product's filmic
 * transform. Identity claims are bit-exact on both reads; change claims name
 * the subject whose pixels must move and the subjects whose pixels must not.
 */
import {
	ACESFilmicToneMapping,
	BufferAttribute,
	BufferGeometry,
	Color,
	DirectionalLight,
	FloatType,
	HemisphereLight,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	RenderTarget,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	WebGPURenderer,
} from 'three/webgpu';
import { vec3 } from 'three/tsl';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import { composeFinishLibraryRecipe, readMaterialLibraryPayload } from '@portfolio/project-model/library';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	MATERIAL_SOLID_WOOD_CAPABILITY,
	recipeHash,
	type MaterialDigestProof,
	type SolidWoodRecipe,
} from '@portfolio/project-model/materials';
import type { SemanticReference } from '@portfolio/project-model/references';
import type { RuntimeScene, SceneEntity, SceneSurfaceRef } from '@portfolio/project-model/scene';
import {
	createFinishPlanners,
	createScenePlanners,
	SCENE_FINISH_PATCH,
	SCENE_MATERIAL_FRAME_SET,
	withFinishInstancePreview,
} from '@portfolio/project-model/scene-planning';
import {
	prepareUnitRuntime,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	validateProjectEnvelope,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createMaterialProofRegistry } from '$lib/authoring/material-proof';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { getMaterial, materialById } from '$lib/content/materials';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import { layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import { resolveSceneSurfaceLook } from '$lib/render/layout/scene-surface-look';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { describeSceneRender, type SceneFormSupport } from '$lib/render/scene-render-description';
import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
import { composeColdReleaseBundle } from '$lib/visitor/visitor-cold-runtime';
import type { MaterialId } from '$lib/types/materials';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject,
	unitRevision,
} from '../../lib/authoring/__fixtures__/unit-envelope-fixtures';

const W = 640;
const H = 400;
const WALL: SceneSurfaceRef = { kind: 'wall-side', wallId: 'wall-rot', side: 'left' };
const SUBJECTS = ['form-plank', 'prim-block', 'prim-plaster', 'wall'] as const;
type Subject = (typeof SUBJECTS)[number];

const labelForMaterial = (id: MaterialId): string => (materialById.has(id) ? getMaterial(id).label : id);
const treatmentFacts = materialTreatmentFacts(labelForMaterial);
const FORM_SUPPORT: SceneFormSupport = {
	evaluate: (form) => {
		const mesh = evaluateFormMesh(form);
		return mesh === null
			? null
			: { evaluationKey: JSON.stringify(form), mesh, plane: form.generator.kind === 'revolve' ? 'plan' : form.generator.plane };
	},
};

/** The runtime Scene the editor Stage reads: the one shared unit runtime preparation. */
function runtimeSceneOf(envelope: ProjectEnvelope): RuntimeScene {
	const prepared = prepareUnitRuntime(envelope);
	if (prepared.kind === 'rejected') throw new Error(`runtime preparation: ${prepared.issues[0]?.message}`);
	return prepared.runtimeScene;
}

type Capture = {
	readonly linear: Float32Array;
	readonly presented: Uint8ClampedArray;
	/** ID coverage per subject (1 = this subject is the visible surface at the pixel). */
	readonly masks: Readonly<Record<Subject, Uint8Array>>;
	readonly png: string;
};

/** A Stage-like host: one retained representation and stores per session. */
function createHost(renderer: WebGPURenderer, flipY: boolean) {
	const scene = new Scene();
	scene.background = new Color(0x1d2026);
	const hemi = new HemisphereLight(0xfff4e6, 0x30343c, 0.9);
	const key = new DirectionalLight(0xfff0dc, 2.4);
	key.position.set(-3, 5, -2);
	scene.add(hemi, key);
	const camera = new PerspectiveCamera(42, W / H, 0.05, 50);
	camera.position.set(0.9, 1.7, -2.4);
	camera.lookAt(1.7, 0.45, 0.5);
	camera.updateMatrixWorld();
	const store = createMaterialStore();
	const geometry = createGeometryStore();
	const entities = createSceneEntityRepresentation({ store, geometry });
	scene.add(entities.object3d);
	let wall: { mesh: Mesh; release: () => void } | null = null;
	const target = new RenderTarget(W, H, { type: FloatType, format: RGBAFormat, colorSpace: LinearSRGBColorSpace, depthBuffer: true, samples: 0 });
	const canvas2d = document.createElement('canvas');
	canvas2d.width = W;
	canvas2d.height = H;
	const ctx2d = canvas2d.getContext('2d', { willReadFrequently: true })!;

	function setWall(runtime: RuntimeScene, layout: CompiledLayoutGeometry): void {
		wall?.release();
		wall = null;
		const look = resolveSceneSurfaceLook(runtime, WALL, undefined, undefined, layout);
		if (look === null || look === undefined) return;
		const chart = layoutWallChart(layout, 'wall-rot');
		if ('kind' in chart) throw new Error(chart.message);
		const geo = new BufferGeometry();
		geo.setAttribute('position', new BufferAttribute(new Float32Array(chart.mesh.positions), 3));
		geo.setAttribute('normal', new BufferAttribute(new Float32Array(chart.mesh.normals), 3));
		geo.setAttribute('uv', new BufferAttribute(new Float32Array(chart.mesh.uvs), 2));
		geo.setIndex(Array.from(chart.mesh.indices));
		const lease = store.acquire(look.material);
		const mesh = new Mesh(geo, lease.material);
		mesh.name = 'wall';
		scene.add(mesh);
		wall = {
			mesh,
			release: () => {
				scene.remove(mesh);
				geo.dispose();
				lease.release();
			},
		};
	}

	const flat = new Map<number, MeshBasicNodeMaterial>();
	const flatOf = (v: number) => {
		let m = flat.get(v);
		if (m === undefined) {
			m = new MeshBasicNodeMaterial();
			m.colorNode = vec3(v, v, v);
			flat.set(v, m);
		}
		return m;
	};
	async function readLinear(): Promise<Float32Array> {
		renderer.toneMapping = NoToneMapping;
		renderer.setRenderTarget(target);
		await renderer.render(scene, camera);
		const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H)) as Float32Array;
		renderer.setRenderTarget(null);
		const out = new Float32Array(W * H * 4);
		if (flipY) for (let y = 0; y < H; y += 1) out.set(raw.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
		else out.set(raw);
		return out;
	}
	/** One flat-ID pass: each subject's body draws its index, everything else 0. */
	async function idMasks(): Promise<Record<Subject, Uint8Array>> {
		const bodies = new Map<Mesh, Subject>();
		for (const subject of SUBJECTS) {
			const root = subject === 'wall' ? (wall?.mesh ?? null) : entities.objectOf(subject);
			root?.traverse((o) => {
				if ((o as Mesh).isMesh) bodies.set(o as Mesh, subject);
			});
		}
		const saved: [Mesh, Mesh['material']][] = [];
		const background = scene.background;
		scene.background = new Color(0, 0, 0);
		scene.traverse((o) => {
			if (!(o as Mesh).isMesh) return;
			const mesh = o as Mesh;
			saved.push([mesh, mesh.material]);
			const subject = bodies.get(mesh);
			mesh.material = flatOf(subject === undefined ? 0 : (SUBJECTS.indexOf(subject) + 1) / 8);
		});
		const ids = await readLinear();
		for (const [mesh, material] of saved) mesh.material = material;
		scene.background = background;
		const masks = Object.fromEntries(SUBJECTS.map((s) => [s, new Uint8Array(W * H)])) as Record<Subject, Uint8Array>;
		for (let p = 0; p < W * H; p += 1) {
			const k = Math.round(ids[p * 4]! * 8) - 1;
			if (k >= 0 && k < SUBJECTS.length) masks[SUBJECTS[k]!][p] = 1;
		}
		return masks;
	}

	async function capture(runtime: RuntimeScene, layout: CompiledLayoutGeometry): Promise<Capture> {
		entities.update(describeSceneRender(runtime, FORM_SUPPORT));
		await entities.idle();
		setWall(runtime, layout);
		const masks = await idMasks();
		const linear = await readLinear();
		renderer.toneMapping = ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1;
		renderer.outputColorSpace = SRGBColorSpace;
		await renderer.render(scene, camera);
		ctx2d.clearRect(0, 0, W, H);
		ctx2d.drawImage(renderer.domElement, 0, 0);
		const presented = ctx2d.getImageData(0, 0, W, H).data;
		return {
			linear,
			presented,
			masks,
			png: renderer.domElement.toDataURL('image/png').slice('data:image/png;base64,'.length),
		};
	}

	function dispose(): void {
		wall?.release();
		for (const m of flat.values()) m.dispose();
		entities.dispose();
		store.dispose();
		target.dispose();
	}
	return { capture, dispose };
}

type Diff = { readonly linearMax: number; readonly linearChanged: number; readonly presentedMax: number; readonly presentedChanged: number };

function diff(a: Capture, b: Capture, subject?: Subject): Diff & { readonly pixels: number } {
	let linearMax = 0;
	let linearChanged = 0;
	let presentedMax = 0;
	let presentedChanged = 0;
	let pixels = 0;
	for (let i = 0; i < W * H; i += 1) {
		if (subject !== undefined && (a.masks[subject][i] === 0 || b.masks[subject][i] === 0)) continue;
		pixels += 1;
		const p = i * 4;
		let lm = 0;
		let pm = 0;
		for (let c = 0; c < 4; c += 1) {
			lm = Math.max(lm, Math.abs(a.linear[p + c]! - b.linear[p + c]!));
			pm = Math.max(pm, Math.abs(a.presented[p + c]! - b.presented[p + c]!));
		}
		linearMax = Math.max(linearMax, lm);
		presentedMax = Math.max(presentedMax, pm);
		if (lm > 0) linearChanged += 1;
		if (pm > 0) presentedChanged += 1;
	}
	return { linearMax, linearChanged, presentedMax, presentedChanged, pixels };
}

const identical = (d: Diff) => d.linearChanged === 0 && d.presentedChanged === 0;
/** A change claim: most of the subject's commonly visible pixels move (and at least 200). */
const moved = (d: Diff & { pixels: number }) => d.pixels >= 200 && d.linearChanged > 0.5 * d.pixels && d.presentedChanged > 0.25 * d.pixels;

async function run(): Promise<Record<string, unknown>> {
	const t0 = performance.now();
	const params = new URLSearchParams(window.location.search);
	const renderer = new WebGPURenderer({ antialias: false, forceWebGL: params.get('backend') === 'webgl2' });
	renderer.setSize(W, H);
	renderer.setPixelRatio(1);
	document.body.appendChild(renderer.domElement);
	await renderer.init();
	const backend = (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend ? 'webgl2' : 'webgpu';
	const flipY = backend === 'webgl2';

	// ── Project: Form plank, Box block, PBR plaster, Artwork, 45° Wall side ──
	const woodRecipe: SolidWoodRecipe = {
		...DEFAULT_SOLID_WOOD_RECIPE,
		distortion: { ...DEFAULT_SOLID_WOOD_RECIPE.distortion, bevelRadiusMeters: 0.01 },
	};
	const hash = await recipeHash(woodRecipe);
	const layout = createEmptyWallFirstLayoutDocument();
	layout.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
	layout.junctions = [
		{ id: 'j-start', point: [0, 0] },
		{ id: 'j-end', point: [4, 4] },
	];
	layout.walls = [
		{
			id: 'wall-rot',
			levelId: 'floor',
			startJunctionId: 'j-start',
			endJunctionId: 'j-end',
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' },
			centerline: { kind: 'line' },
		} as LayoutWall,
	];
	const entities: SceneEntity[] = [
		{
			kind: 'form',
			id: 'form-plank',
			name: 'Oak Plank',
			position: [1.55, 0.3, -0.45],
			rotation: [0, 0.3, 0],
			materialId: 'wood-walnut',
			materialInstanceId: 'fin-wood',
			castShadow: true,
			receiveShadow: true,
			form: {
				generator: {
					kind: 'extrude',
					plane: 'plan',
					extent: 0.08,
					outline: [
						{ key: 1, u: 0, v: 0, smooth: false },
						{ key: 2, u: 0.8, v: 0, smooth: false },
						{ key: 3, u: 0.8, v: 0.25, smooth: false },
						{ key: 4, u: 0, v: 0.25, smooth: false },
					],
					holes: [],
				},
				scale: [1, 1, 1],
				nextKey: 5,
			},
		} as SceneEntity,
		{
			kind: 'primitive',
			id: 'prim-block',
			name: 'Wood Block',
			primitive: 'box',
			dimensions: { width: 0.3, height: 0.2, depth: 0.4 },
			position: [1.2, 0.1, 0.25],
			rotation: [0, 0, 0],
			materialId: 'wood-walnut',
			materialInstanceId: 'fin-wood',
			castShadow: true,
			receiveShadow: true,
		} as SceneEntity,
		{
			kind: 'primitive',
			id: 'prim-plaster',
			name: 'Plaster Block',
			primitive: 'box',
			dimensions: { width: 0.4, height: 0.4, depth: 0.4 },
			position: [2.3, 0.2, 0.9],
			rotation: [0, 0, 0],
			materialId: 'plaster-warm',
			castShadow: true,
			receiveShadow: true,
		} as SceneEntity,
	];
	const project = await createUnitProject({
		id: 'project-c1-lifecycle',
		name: 'C1 Lifecycle',
		layout,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			palette: [{ id: 'accent', name: 'Teak Tint', color: '#4f738a' }],
			materials: [{ id: 'fin-wood', name: 'Walnut Craft', base: { material: hash } }],
			entities,
			surfaceFinishes: [{ surface: WALL, finish: { materialInstanceId: 'fin-wood' } }],
		},
		resources: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			resources: [{ kind: 'material', id: hash, contentRevision: hash, pin: null, unresolved: null, material: { recipe: woodRecipe, images: [] } }],
		},
	} as never);
	const locked: ProjectEnvelope = {
		...project,
		dependencyLock: {
			...project.dependencyLock,
			entries: [
				...project.dependencyLock.entries,
				{
					domain: 'resource:material',
					subjectKind: 'resource',
					subjectId: hash,
					instancePath: [],
					contentRevision: hash,
					requiredCapabilities: [MATERIAL_SOLID_WOOD_CAPABILITY],
					pin: null,
				},
			],
		},
	};
	const revision = unitRevision(locked.id);
	const admitted = await admitUnitProject(locked, revision);
	if (admitted.kind !== 'admitted') throw new Error(`admission: ${admitted.message}`);
	const proofs = createMaterialProofRegistry();
	const coordinator = await createUnitCoordinator({
		baseline: { revision, source: admitted.project, canonicalJson: admitted.canonicalJson, sourceContentId: admitted.sourceContentId },
		planners: [
			...createFinishPlanners({
				labelForMaterial,
				treatmentFacts,
				materialProof: (): MaterialDigestProof => proofs.proof() as MaterialDigestProof,
				targetAnalysis: (requests) =>
					requests.map((request) => ({
						subject: request.subject,
						geometryRevision: request.expectedGeometryRevision,
						metricBasis: { uvMeters: [1, 1], surfaceMeters: [1, 1] },
						draws: [{ drawKey: String(request.subject), uvSets: [0], normalFrameSets: [0] }],
					})) as never,
			}),
			...createScenePlanners(),
		],
		mintRevisionId: (ordinal) => `revision-${ordinal + 1}`,
	});
	let op = 0;
	const intent = (kind: string, payload: unknown, targets: SemanticReference[] = []): AuthoringIntent => ({
		version: 1,
		kind,
		operationId: `c1-life-${++op}`,
		expectedRevision: coordinator.acceptedRevision(),
		targets,
		payload: payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds: [],
	});
	const entityTarget = (id: string): SemanticReference => ({
		version: 1,
		domain: 'scene',
		revision: { kind: 'exact', contentRevision: coordinator.current().source.units.scene.header.contentRevision },
		subject: { kind: 'entity', id },
		instancePath: [],
		location: { kind: 'project-root' },
		componentId: null,
		capabilityId: null,
	});
	const wallTarget = (): SemanticReference => ({
		version: 1,
		domain: 'layout',
		revision: { kind: 'exact', contentRevision: coordinator.current().source.units.layout.header.contentRevision },
		subject: { kind: 'wall', id: 'wall-rot' },
		instancePath: [],
		location: { kind: 'layout-location', levelId: 'floor', structureInstancePath: [] },
		componentId: 'side:left',
		capabilityId: null,
	});
	const accept = async (label: string, i: AuthoringIntent) => {
		const r = await coordinator.accept(i);
		if (r.kind !== 'accepted') throw new Error(`${label}: ${JSON.stringify(r)}`);
	};
	const current = () => coordinator.current().source;
	const layoutOf = (env: ProjectEnvelope) => compileWallFirstLayoutGeometry(env.units.layout.data).geometry;

	const host = createHost(renderer, flipY);
	const caps: Record<string, Capture> = {};
	const shot = async (name: string, runtime: RuntimeScene, geometry: CompiledLayoutGeometry, h = host) => {
		caps[name] = await h.capture(runtime, geometry);
		return caps[name]!;
	};

	// S0 · assignment with the family-default frame.
	await shot('s0-assigned-default', runtimeSceneOf(current()), layoutOf(current()));
	// S1 · frame assignment: Form extrusion axis, Box rigid shared stock, Wall chainage.
	await accept('form frame', intent(SCENE_MATERIAL_FRAME_SET, { entityIds: ['form-plank'], materialFrame: { mode: 'construction-axis', axis: 'extrusion' } }, [entityTarget('form-plank')]));
	await accept('box frame', intent(SCENE_MATERIAL_FRAME_SET, { entityIds: ['prim-block'], materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0.35, 0], sharedStockId: 'bench' } }, [entityTarget('prim-block')]));
	await accept('wall frame', intent(SCENE_MATERIAL_FRAME_SET, { surfaces: [WALL], materialFrame: { mode: 'construction-axis', axis: 'chainage' } }, [wallTarget()]));
	await shot('s1-frames', runtimeSceneOf(current()), layoutOf(current()));
	// S2 · frame change on the Box only.
	await accept('box frame change', intent(SCENE_MATERIAL_FRAME_SET, { entityIds: ['prim-block'], materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0.9, 0.35, 0], sharedStockId: 'bench' } }, [entityTarget('prim-block')]));
	await shot('s2-frame-change', runtimeSceneOf(current()), layoutOf(current()));
	// S3 · Finish overrides (palette colour + roughness) on every user; metalness is refused.
	const users = ['entity:form-plank', 'entity:prim-block', 'surface:["wall-side","wall-rot","left"]'];
	await accept(
		'overrides',
		intent(SCENE_FINISH_PATCH, {
			finish: { project: 'fin-wood' },
			mode: 'all',
			selectedUsers: users,
			expectedUsers: users,
			edits: [
				{ field: 'color', op: 'set', value: { slot: 'accent' } },
				{ field: 'roughness', op: 'set', value: 0.24 },
			],
		}),
	);
	await shot('s3-overrides', runtimeSceneOf(current()), layoutOf(current()));
	const refused = await coordinator.accept(
		intent(SCENE_FINISH_PATCH, { finish: { project: 'fin-wood' }, mode: 'all', selectedUsers: users, expectedUsers: users, edits: [{ field: 'metalness', op: 'set', value: 0.85 }] }),
	);
	await shot('s3b-after-refusal', runtimeSceneOf(current()), layoutOf(current()));
	// S4 · live Preview of another Finish on the Form, then Cancel.
	const accepted = runtimeSceneOf(current());
	const bytesBeforePreview = JSON.stringify(current().units);
	const preview = withFinishInstancePreview(accepted, {
		users: ['entity:form-plank'],
		instance: { id: 'preview-finish', name: 'Preview', base: { material: hash }, overrides: { color: '#9c2d1f', roughness: 0.14 } },
		materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 1.2, 0] },
	}) as unknown as RuntimeScene;
	await shot('s4-preview', preview, layoutOf(current()));
	const cancelled = withFinishInstancePreview(accepted, null) as unknown as RuntimeScene;
	await shot('s4b-cancelled', cancelled, layoutOf(current()));
	const previewUnitsUnchanged = JSON.stringify(current().units) === bytesBeforePreview;
	// S5 · Form geometry revision, exact Undo, then redo.
	await accept('resize', intent('set-form-size', { entityId: 'form-plank', scale: [1.4, 2.0, 1.0] }, [entityTarget('form-plank')]));
	await shot('s5-resized', runtimeSceneOf(current()), layoutOf(current()));
	const undo = await coordinator.undo();
	await shot('s5b-undone', runtimeSceneOf(current()), layoutOf(current()));
	await accept('resize again', intent('set-form-size', { entityId: 'form-plank', scale: [1.4, 2.0, 1.0] }, [entityTarget('form-plank')]));
	await shot('s5c-resized-again', runtimeSceneOf(current()), layoutOf(current()));
	host.dispose();

	// S6 · cold reopen: serialized bytes → validate → admit → a fresh host and stores.
	const serialized = JSON.stringify(current());
	const validated = validateProjectEnvelope(JSON.parse(serialized));
	if (!validated.success) throw new Error('cold reopen validation failed');
	const cold = await admitSource(validated.envelope, { acceptedRevision: unitRevision(validated.envelope.id), sessionEpoch: 'cold' });
	if (cold.kind !== 'admitted') throw new Error(`cold reopen admission: ${cold.kind}`);
	const coldHost = createHost(renderer, flipY);
	await shot('s6-cold-reopen', runtimeSceneOf(validated.envelope), layoutOf(validated.envelope), coldHost);
	coldHost.dispose();

	// S7 · detached Preview through the visitor's release preparation. Release
	// refuses native Forms (product policy), so the releasable source is the same
	// accepted project without the Form; its live render is the control.
	const releasableBase = await createUnitProject({
		id: 'project-c1-release',
		name: 'C1 Release',
		layout: validated.envelope.units.layout.data,
		scene: {
			...validated.envelope.units.scene.data,
			entities: validated.envelope.units.scene.data.entities.filter((e: { kind: string }) => e.kind !== 'form'),
		},
		resources: validated.envelope.units.resources.data,
	} as never);
	const releasable: ProjectEnvelope = { ...releasableBase, dependencyLock: { ...releasableBase.dependencyLock, entries: [...releasableBase.dependencyLock.entries, ...locked.dependencyLock.entries.filter((e) => e.subjectId === hash)] } };
	const releasableHost = createHost(renderer, flipY);
	await shot('s7-release-live', runtimeSceneOf(releasable), layoutOf(releasable), releasableHost);
	releasableHost.dispose();
	const bundle = composeColdReleaseBundle({ document: JSON.parse(JSON.stringify(releasable)), manifest: { releaseId: 'c1-detached', bytesByUri: new Map() } });
	const detachedHost = createHost(renderer, flipY);
	await shot('s7-detached-preview', bundle.scene, bundle.geometry, detachedHost);
	detachedHost.dispose();
	bundle.dispose();

	// S8 · Library transfer: compose → JSON → read → a second project; the same
	// subject in the source project (same id, frame and transform) is the control.
	const finish = validated.envelope.units.scene.data.materials.find((m) => m.id === 'fin-wood')!;
	const composed = composeFinishLibraryRecipe({
		name: finish.name,
		base: { material: woodRecipe },
		overrides: finish.overrides,
		palette: validated.envelope.units.scene.data.palette,
		imageIndex: { byHash: () => null, hashOf: () => null }, // solid-wood/v1 carries no images
	});
	if (!composed.ok) throw new Error('library compose refused');
	const read = readMaterialLibraryPayload(JSON.parse(JSON.stringify(composed.payload)));
	if (!read.success) throw new Error('library read refused');
	const importedHash = await recipeHash(read.payload.recipe);
	const block = validated.envelope.units.scene.data.entities.find((e) => e.id === 'prim-block')!;
	const target = await createUnitProject({
		id: 'project-c1-target',
		name: 'Target',
		layout,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			palette: [],
			materials: [{ id: 'fin-imported', name: read.payload.name, base: { material: importedHash } }],
			entities: [{ ...block, materialInstanceId: 'fin-imported' } as SceneEntity],
		},
		resources: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			resources: [{ kind: 'material', id: importedHash, contentRevision: importedHash, pin: null, unresolved: null, material: { recipe: read.payload.recipe, images: [] } }],
		},
	} as never);
	const sourceOnlyBlock = {
		...runtimeSceneOf(validated.envelope),
		entities: runtimeSceneOf(validated.envelope).entities.filter((e: { id: string }) => e.id === 'prim-block'),
		surfaceFinishes: [],
	} as RuntimeScene;
	const transferHost = createHost(renderer, flipY);
	await shot('s8-source-block', sourceOnlyBlock, layoutOf(target), transferHost);
	await shot('s8b-imported-block', runtimeSceneOf(target), layoutOf(target), transferHost);
	transferHost.dispose();

	// ── Claims ────────────────────────────────────────────────────────────────
	const c = caps;
	const region = (s: Subject) => s;
	const d = {
		frameAssignForm: diff(c['s0-assigned-default']!, c['s1-frames']!, region('form-plank')),
		frameAssignBlock: diff(c['s0-assigned-default']!, c['s1-frames']!, region('prim-block')),
		frameAssignPlaster: diff(c['s0-assigned-default']!, c['s1-frames']!, region('prim-plaster')),
		frameChangeBlock: diff(c['s1-frames']!, c['s2-frame-change']!, region('prim-block')),
		frameChangeForm: diff(c['s1-frames']!, c['s2-frame-change']!, region('form-plank')),
		overridesForm: diff(c['s2-frame-change']!, c['s3-overrides']!, region('form-plank')),
		overridesBlock: diff(c['s2-frame-change']!, c['s3-overrides']!, region('prim-block')),
		overridesPlaster: diff(c['s2-frame-change']!, c['s3-overrides']!, region('prim-plaster')),
		refusalWhole: diff(c['s3-overrides']!, c['s3b-after-refusal']!),
		previewForm: diff(c['s3-overrides']!, c['s4-preview']!, region('form-plank')),
		previewBlock: diff(c['s3-overrides']!, c['s4-preview']!, region('prim-block')),
		cancelWhole: diff(c['s3-overrides']!, c['s4b-cancelled']!),
		resizeForm: diff(c['s3-overrides']!, c['s5-resized']!, region('form-plank')),
		undoWhole: diff(c['s3-overrides']!, c['s5b-undone']!),
		coldReopenWhole: diff(c['s5c-resized-again']!, c['s6-cold-reopen']!),
		detachedWhole: diff(c['s7-release-live']!, c['s7-detached-preview']!),
		libraryTransferWhole: diff(c['s8-source-block']!, c['s8b-imported-block']!),
		plasterAcrossLifecycle: [
			's1-frames',
			's2-frame-change',
			's3-overrides',
			's4-preview',
			's5-resized',
			's5c-resized-again',
			's6-cold-reopen',
			's7-release-live',
			's7-detached-preview',
		].map((k) => diff(c['s0-assigned-default']!, c[k]!, region('prim-plaster'))),
	};
	const wallDiffs = {
		frameAssignWall: diff(c['s0-assigned-default']!, c['s1-frames']!, 'wall'),
		overridesWall: diff(c['s2-frame-change']!, c['s3-overrides']!, 'wall'),
	};
	const checks = {
		frameAssignmentMovesForm: moved(d.frameAssignForm),
		frameAssignmentMovesBlock: moved(d.frameAssignBlock),
		frameAssignmentMovesWall: moved(wallDiffs.frameAssignWall),
		frameChangeMovesBlockOnly: moved(d.frameChangeBlock) && identical(d.frameChangeForm),
		overridesMoveEveryUserOnly: moved(d.overridesForm) && moved(d.overridesBlock) && moved(wallDiffs.overridesWall) && identical(d.overridesPlaster),
		unsupportedOverrideRefused: refused.kind === 'rejected',
		refusalLeavesPixelsIdentical: identical(d.refusalWhole),
		previewMovesFormOnly: moved(d.previewForm) && identical(d.previewBlock),
		cancelRestoresBitExact: identical(d.cancelWhole) && previewUnitsUnchanged,
		geometryRevisionMovesForm: moved(d.resizeForm),
		undoRestoresBitExact: undo.kind === 'restored' && identical(d.undoWhole),
		coldReopenBitExact: identical(d.coldReopenWhole),
		detachedPreviewBitExact: identical(d.detachedWhole),
		libraryTransferBitExact: identical(d.libraryTransferWhole),
		pbrPlasterUnchangedAcrossLifecycle: d.plasterAcrossLifecycle.every(identical),
		serializedCarriesNoDerivedState: !serialized.includes('invBasis') && !serialized.includes('evaluatedMesh'),
	};
	const frames: Record<string, string> = {};
	for (const [name, cap] of Object.entries(caps)) frames[`lifecycle-${name}`] = cap.png;
	renderer.dispose();
	return {
		backend,
		elapsedMs: Math.round(performance.now() - t0),
		checks,
		diffs: { ...d, ...wallDiffs },
		subjectPixels: Object.fromEntries(SUBJECTS.map((s) => [s, c['s0-assigned-default']!.masks[s].reduce((n, v) => n + v, 0)])),
		frames,
	};
}

declare global {
	interface Window {
		c1Lifecycle: { run: () => Promise<Record<string, unknown>> };
	}
}

window.c1Lifecycle = { run };
