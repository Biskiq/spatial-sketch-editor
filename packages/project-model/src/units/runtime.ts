/**
 * F.2 unit runtime preparation — the one live read path for an admitted project.
 *
 * The Layout compiles through the one canonical geometry core. The Scene
 * payload resolves through the landed Scene resolver, which is Camera-free. The
 * **Camera unit**, not the Scene, supplies navigation: its views and its
 * connections resolve into their own runtime value, indexed by the one
 * navigation graph. Hard rule 2 therefore holds at runtime too — a Camera edit
 * cannot change a Scene-keyed input, and a Scene edit cannot change navigation.
 *
 * Runtime-safe: no editor, renderer, Svelte or Three import.
 */

import { objectDefinitionOf } from '../object-definition';
import {
	compileLayoutDocumentFreshly,
	compileWallFirstLayoutGeometry,
	layoutDocumentGenerationOf,
	type CompiledLayoutGeometry,
	type LayoutGeometryIssue,
} from '@portfolio/layout-core/geometry';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { countWork, p2311Measure } from '@portfolio/layout-core/kernel';
import {
	createNavigationGraph,
	resolveNavigationDocument,
	resolveSceneDocument,
	SCENE_WORLD_LOCAL_FORMAT_VERSION,
	type NavigationGraph,
	type RuntimeScene,
	type SceneConnection,
	type SceneDocument,
} from '../scene';
import type { SceneValidationOptions } from '../scene-validation';
import type { ShapeIssue } from '../strict-shape';
import { CAMERA_UNIT_SCENE_VALIDATION } from './camera-connectivity';
import type {
	CameraFreeSceneDocument,
	CameraUnitPayload,
	ProjectEnvelope,
	ResourceUnitPayload,
	UnitDomain,
} from './types';
import {
	validateProjectEnvelope,
	type EnvelopeClosureFinding,
	type EnvelopeDiagnostic,
} from './validate';
import { materialRuntimeIndexOf } from './material-index';

/**
 * A compile store the caller's surface owns, read as the runtime needs it.
 *
 * The editor host's per-document session satisfies it (one store per Level and
 * the document generation), and so does a re-admission that re-serves a result
 * it already compiled. Naming only `compile` keeps the runtime independent of
 * how a session keeps its stores.
 */
export type UnitRuntimeCompileStore = {
	compile(document: LayoutDocumentFields): {
		readonly geometry: CompiledLayoutGeometry;
		readonly issues: readonly LayoutGeometryIssue[];
		readonly generationId?: string;
	};
};

export type UnitRuntimeReady = {
	readonly kind: 'ready';
	readonly envelope: ProjectEnvelope;
	readonly geometry: CompiledLayoutGeometry;
	readonly issues: readonly LayoutGeometryIssue[];
	/**
	 * The compile generation every Stage reference and selection carries, so an
	 * accepted surface change invalidates exactly the consumers keyed by it.
	 *
	 * It is the document compile's own digest when the host supplied a store,
	 * and the one-Level session-less digest otherwise — never a fabricated
	 * token from the content id.
	 */
	readonly generationId: string;
	/**
	 * Repairable authored bindings the envelope does not resolve yet. They are
	 * disclosed, never rewritten into a fabricated resolution, and do not block
	 * preparation or admission.
	 */
	readonly diagnostics: readonly EnvelopeDiagnostic[];
	/**
	 * Executable resource requirements the envelope cannot satisfy. This is a
	 * separate answer from structural refusal: the source can be read and shown,
	 * but execution (F4 acceptance, Save, release) must refuse it.
	 */
	readonly closure: readonly EnvelopeClosureFinding[];
	/** Object composition and world presentation, resolved from the Scene unit. */
	readonly runtimeScene: RuntimeScene;
	/** Navigation, resolved from the Camera unit and indexed for its one evaluator. */
	readonly graph: NavigationGraph;
};

/**
 * The parts of a prepared runtime a live host can offer back to preparation.
 *
 * A host passes the runtime it is already showing, exactly as it passes its
 * compile session: preparation then reuses the Scene and navigation values whose
 * authored units are unchanged instead of resolving them again. The envelope is
 * the record of the unit revisions those values were prepared from.
 */
export type RetainedUnitRuntime = Pick<UnitRuntimeReady, 'envelope' | 'runtimeScene' | 'graph'>;

export type UnitRuntimeRejection = {
	readonly kind: 'rejected';
	readonly reason: 'invalid-envelope' | 'scene-invalid';
	readonly issues: readonly ShapeIssue[];
};

export type UnitRuntimePreparation = UnitRuntimeReady | UnitRuntimeRejection;

/** The successful half of `validateProjectEnvelope`, as preparation receives it. */
export type ValidatedProjectEnvelope = {
	readonly success: true;
	readonly envelope: ProjectEnvelope;
	readonly diagnostics: readonly EnvelopeDiagnostic[];
	readonly closure: readonly EnvelopeClosureFinding[];
};

/**
 * The Camera-free Scene document for the landed resolver.
 *
 * The Scene unit is not a second source: this is a transient read projection of
 * the unit's own records, never installed, serialized or accepted. Navigation is
 * empty here by construction — the Camera unit never enters a Scene document on
 * this path.
 */
function cameraFreeSceneProjection(scene: CameraFreeSceneDocument): SceneDocument {
	return {
		formatVersion: SCENE_WORLD_LOCAL_FORMAT_VERSION,
		textures: scene.textures,
		materials: scene.materials,
		entities: scene.entities,
		...(scene.clusters === undefined ? {} : { clusters: scene.clusters }),
		navigationNodes: [],
		connections: [],
	};
}

/**
 * The Camera unit's navigation records for the navigation resolver.
 *
 * A view is the non-editorial half of a navigation node, so this is the one
 * landed mapping — the same records Camera-unit admission reads, not a second
 * graph.
 */
function navigationProjectionForRuntime(
	camera: CameraUnitPayload,
): Pick<SceneDocument, 'navigationNodes' | 'connections'> {
	return {
		navigationNodes: camera.views.map((view) => ({
			id: view.id,
			label: view.label,
			position: [...view.eye] as [number, number, number],
			cameraTarget: [...view.target] as [number, number, number],
			fov: view.fov,
			connectedNodeIds: [...view.connectedViewIds],
		})),
		connections: camera.connections as SceneConnection[],
	};
}

/**
 * Whether an authored unit of the previous runtime is the same content as the
 * unit being prepared.
 *
 * The unit content revision is F.2's own content identity for a unit and is
 * derived from that unit's data by the acceptance adapter
 * (`normalizeUnitEnvelope`), which is also the rule the coordinator uses to
 * share an unchanged unit object between accepted revisions. Identity is enough
 * here for the same reason: nothing downstream reads a unit header.
 */
function sameUnitContent(
	previous: ProjectEnvelope,
	next: ProjectEnvelope,
	domain: UnitDomain,
): boolean {
	return (
		previous.id === next.id &&
		previous.units[domain].header.contentRevision === next.units[domain].header.contentRevision
	);
}

/** The previous Scene value, or `null` when either of its inputs moved. */
function retainedSceneOf(
	previous: RetainedUnitRuntime | undefined,
	envelope: ProjectEnvelope,
): RuntimeScene | null {
	if (previous === undefined) return null;
	// The resolved Scene carries the resource unit's approved model footprints, so
	// both authored inputs must be unchanged before it can be reused.
	if (!sameUnitContent(previous.envelope, envelope, 'scene')) return null;
	if (!sameUnitContent(previous.envelope, envelope, 'resources')) return null;
	return previous.runtimeScene;
}

function sameContent(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	const kind = Object.getPrototypeOf(a);
	if (kind !== Object.getPrototypeOf(b)) return false;
	if (Array.isArray(a)) {
		const other = b as readonly unknown[];
		return a.length === other.length && a.every((value, i) => sameContent(value, other[i]));
	}
	if (a instanceof Map) {
		const other = b as ReadonlyMap<unknown, unknown>;
		return (
			a.size === other.size &&
			[...a].every(([key, value]) => other.has(key) && sameContent(value, other.get(key)))
		);
	}
	if (kind !== Object.prototype && kind !== null) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) &&
				sameContent((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
		)
	);
}

/**
 * Give every member and every entity that an edit left alone back as the value it was. Renderers tell a new
 * sky from a new world by that, and a new world is solved again from nothing.
 */
function keepUnchanged(
	previous: RetainedUnitRuntime | undefined,
	next: RuntimeScene,
): RuntimeScene {
	if (previous === undefined) return next;
	const before = previous.runtimeScene;
	const known = new Map(before.entities.map((entity) => [entity.id, entity]));
	const scene: RuntimeScene = {
		...next,
		entities: next.entities.map((entity) => {
			const old = known.get(entity.id);
			return old !== undefined && sameContent(old, entity) ? old : entity;
		}),
	};
	const old = before as unknown as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(scene).map(([key, value]) => [
			key,
			sameContent(old[key], value) ? old[key] : value,
		]),
	) as unknown as RuntimeScene;
}

/** The resources unit's approved model footprints, keyed by resource id. */
function modelFootprintsOf(
	resources: ResourceUnitPayload,
): Map<string, { width: number; depth: number }> {
	const footprints = new Map<string, { width: number; depth: number }>();
	for (const resource of resources.resources) {
		if (resource.kind !== 'model' || resource.model === undefined) continue;
		const { width, depth } = resource.model.placement.footprint;
		footprints.set(resource.id, { width, depth });
	}
	return footprints;
}

/** The previous navigation value, or `null` when the Camera unit moved. */
function retainedNavigationOf(
	previous: RetainedUnitRuntime | undefined,
	envelope: ProjectEnvelope,
): NavigationGraph | null {
	if (previous === undefined) return null;
	if (!sameUnitContent(previous.envelope, envelope, 'camera')) return null;
	return previous.graph;
}

/**
 * Validate and prepare one envelope for a live runtime.
 *
 * Structural validation is `validateProjectEnvelope`; preparation is the one
 * canonical compile plus the one Scene resolve. Blocking Layout issues are
 * returned, not swallowed: the caller decides whether they block its surface.
 */
export function prepareUnitRuntime(
	input: unknown,
	sceneOptions: SceneValidationOptions = {},
): UnitRuntimePreparation {
	countWork('unit-runtime:prepare');
	const validated = validateProjectEnvelope(input);
	if (!validated.success) {
		return { kind: 'rejected', reason: 'invalid-envelope', issues: validated.issues };
	}
	return prepareValidatedUnitRuntime(validated, sceneOptions);
}

/**
 * The preparation half of `prepareUnitRuntime`, for a caller that has **already**
 * run `validateProjectEnvelope` on this exact value.
 *
 * Admission is such a caller: it validates the envelope to answer its own
 * question and would otherwise validate the same bytes a second time inside
 * preparation. The two halves are separate functions rather than a "skip
 * validation" flag so the one exported entry point keeps its single meaning, and
 * the validated value — not a bare envelope — is what proves the check ran.
 */
export function prepareValidatedUnitRuntime(
	validated: ValidatedProjectEnvelope,
	sceneOptions: SceneValidationOptions = {},
	/**
	 * An optional per-document compile store owned by the caller's surface. A
	 * long-lived editor host passes the same store for every preparation, so a
	 * compile after one accepted edit reuses every untouched Level as well as its
	 * retained units. Absent, preparation is the cold canonical compile — the
	 * boot, Preview and visitor runtime's own path, which must not carry editor
	 * state between sources.
	 */
	compileSession?: UnitRuntimeCompileStore,
	/**
	 * The runtime the caller is already showing, if it has one.
	 *
	 * Each part is reused only when its own authored inputs are unchanged: the
	 * Scene when the Scene and resources units are, navigation when the Camera
	 * unit is. A Scene that was resolved again keeps the members whose content is
	 * the same. `sceneOptions` is the caller's host policy for those same units, so
	 * a caller whose policy changes while the units stay identical must not offer
	 * a previous runtime — admission derives it from the envelope and the host
	 * catalogue, which is what makes the reuse sound there.
	 *
	 * Absent, preparation resolves every part: boot, Preview and the visitor
	 * runtime keep the cold path and carry no editor state between sources.
	 */
	previous?: RetainedUnitRuntime,
): UnitRuntimeReady | UnitRuntimeRejection {
	countWork('unit-runtime:prepare-validated');
	const envelope = validated.envelope;
	// A host's per-document store IS the document compile: it owns one store
	// per Level and names the document generation. Without one, a one-Level
	// source keeps the session-less read (the same result shape, G0) and a stored
	// document compiles through the cold document oracle.
	const hostCompiled = compileSession?.compile(envelope.units.layout.data);
	const sessionless = hostCompiled
		? null
		: envelope.units.layout.data.levels.length > 1
			? compileLayoutDocumentFreshly(envelope.units.layout.data)
			: null;
	const result =
		hostCompiled ?? sessionless ?? compileWallFirstLayoutGeometry(envelope.units.layout.data);
	const geometry = result.geometry;
	const issues = result.issues;
	const generationId =
		hostCompiled?.generationId ??
		sessionless?.generationId ??
		layoutDocumentGenerationOf(envelope.units.layout.data, geometry);

	let runtimeScene = retainedSceneOf(previous, envelope);
	if (runtimeScene === null) {
		try {
			runtimeScene = p2311Measure('scene-resolve', () => {
				countWork('scene:resolve');
				return resolveSceneDocument(
					cameraFreeSceneProjection(envelope.units.scene.data),
					// Force the Camera-unit policy after merging the host's catalogue
					// options: editor admission and visitor preparation share one answer.
					// The project-Scene link projection is on because the owning unit's
					// version check already admitted this payload.
					{ ...sceneOptions, ...CAMERA_UNIT_SCENE_VALIDATION, projectSceneLinks: true },
				);
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Scene preparation failed';
			return {
				kind: 'rejected',
				reason: 'scene-invalid',
				issues: [{ path: '$.units.scene', code: 'scene_invalid', message }],
			};
		}
		// The approved placement is read-projection data, never authored into the
		// envelope: a model resource's footprint sizes its generic fallback. It is
		// part of the resolved Scene, so it is read only on a cache miss — a retained
		// Scene already carries the footprints it was resolved with, and a Scene-only
		// edit must not walk an unchanged resources unit.
		const objectDefinitions = new Map(
			envelope.units.scene.data.entities.flatMap((root) => {
				if (root.kind !== 'assembly') return [];
				const definition = objectDefinitionOf(envelope, root)?.objectDefinition;
				return definition === undefined ? [] : [[root.id, definition] as const];
			}),
		);
		if (objectDefinitions.size > 0) runtimeScene = { ...runtimeScene, objectDefinitions };
		const modelFootprints = modelFootprintsOf(envelope.units.resources.data);
		if (modelFootprints.size > 0) runtimeScene = { ...runtimeScene, modelFootprints };
		// The material index is the resources unit's read projection: definitions
		// and verified image identities the renderer resolves through. It never
		// enters the Scene bytes, and a retained Scene carries the one it was
		// resolved with because reuse is keyed on both units.
		const materialIndex = materialRuntimeIndexOf(envelope.units.resources.data);
		if (materialIndex !== undefined) runtimeScene = { ...runtimeScene, materialIndex };
		// The Look is the Scene unit's own world presentation: the internal
		// world-local document deliberately does not carry it, so it is attached to
		// the runtime value every surface shares. Reuse is keyed by this same unit,
		// so a retained Scene already carries both.
		const sceneUnit = envelope.units.scene.data;
		if (
			sceneUnit.fog !== undefined ||
			sceneUnit.palette !== undefined ||
			sceneUnit.environment !== undefined ||
			sceneUnit.surfaceFinishes !== undefined
		) {
			runtimeScene = {
				...runtimeScene,
				...(sceneUnit.palette === undefined ? {} : { palette: sceneUnit.palette }),
				...(sceneUnit.fog === undefined ? {} : { fog: sceneUnit.fog }),
				...(sceneUnit.environment === undefined ? {} : { environment: sceneUnit.environment }),
				...(sceneUnit.surfaceFinishes === undefined
					? {}
					: { surfaceFinishes: sceneUnit.surfaceFinishes }),
			};
		}
		runtimeScene = keepUnchanged(previous, runtimeScene);
	}

	let graph = retainedNavigationOf(previous, envelope);
	if (graph === null) {
		try {
			graph = p2311Measure('navigation-resolve', () => {
				countWork('navigation:resolve');
				return createNavigationGraph(
					resolveNavigationDocument(navigationProjectionForRuntime(envelope.units.camera.data), {
						...sceneOptions,
						...CAMERA_UNIT_SCENE_VALIDATION,
					}),
				);
			});
		} catch (error) {
			// Unreachable through admission — Camera-unit admission runs the same
			// validator — so this is the honest answer rather than a silent empty graph.
			const message = error instanceof Error ? error.message : 'Navigation preparation failed';
			return {
				kind: 'rejected',
				reason: 'scene-invalid',
				issues: [{ path: '$.units.camera', code: 'scene_invalid', message }],
			};
		}
	}

	return {
		kind: 'ready',
		envelope,
		geometry,
		issues,
		generationId,
		diagnostics: validated.diagnostics,
		closure: validated.closure,
		runtimeScene,
		graph,
	};
}
