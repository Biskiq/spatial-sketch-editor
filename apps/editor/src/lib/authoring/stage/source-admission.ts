import { areEquivalentLayoutClones } from '@portfolio/layout-core/world';
import type { CompiledLayoutGeometryResult } from '@portfolio/layout-core/geometry';
import { sealCompiledLayoutSnapshot } from '@portfolio/layout-core/geometry';
/**
 * Source admission — **admission equals runtime preparation**.
 *
 * A source is shown only when it is one valid F.2 envelope, prepares through the
 * one unit runtime (canonical Layout compile, Scene resolve, Camera-unit graph),
 * and its canonical compile has no blocking issue. That is exactly the shape the
 * visitor runtime uses, so a source the editor shows is a source a visitor can
 * prepare.
 *
 * Three distinct outcomes, deliberately not collapsed:
 *
 * - `refused` — the envelope validator rejected the payload (malformed,
 *  pre-epoch, unknown version). The viewer is told it is not a supported
 *  source; the Stage never renders.
 * - `diagnostics` — the payload validates, but its canonical compile has blocking
 *  issues. The Stage never renders a silent empty or partial scene.
 * - `admitted` — validated, compiled clean, Scene resolved, Camera graph built,
 *  content identity computed. This is the only outcome that yields a
 *  `StageReadSnapshot`.
 *
 * The content identity is the envelope source-content digest, so boot, local
 * acceptance and the server-side conditional Save cannot disagree about what
 * "the same content" means.
 *
 * Runtime-safe, pure and read-only: nothing here writes a project, calls
 * `saveProject`, or mutates the supplied payload.
 */
import {
	hasBlockingLayoutIssues,
	sameWallSampling,
	type CompiledLayoutGeometry,
	type LayoutDocumentCompileSession,
	type LayoutGeometryIssue,
} from '@portfolio/layout-core/geometry';
import { layoutDatumElevation } from '@portfolio/layout-core/room';
import { measureWorkAsync, p2311Measure } from '@portfolio/layout-core/kernel';
import { freezeF4Data } from '@portfolio/project-model/f4';
import type { AcceptedRevision } from '@portfolio/project-model/references';
import type { ProjectIssue, ShapeIssue } from '@portfolio/project-model/package';
import { createUnitReadContext } from '@portfolio/project-model/references/unit-resolution';
import {
	computeEnvelopeSourceContentId,
	prepareValidatedUnitRuntime,
	serializeValidatedProjectEnvelope,
	validateProjectEnvelope,
	UNIT_ENVELOPE_SOURCE_KIND,
	UNIT_ENVELOPE_SOURCE_VERSION,
	type ProjectEnvelope,
	type RetainedUnitRuntime,
	type UnitDomain,
	type UnitRuntimeReady,
} from '@portfolio/project-model/units';

import { CATALOGUE_SCENE_VALIDATION_OPTIONS } from '$lib/content/scene-validation';

import type { StageDomainRead, StageLayoutLevelBounds, StageReadSnapshot } from './accepted-read';
export type { StageDomainRead, StageReadSnapshot } from './accepted-read';
import { attachUnitStageSource } from './unit-stage-source';
import { proofForEnvelope, type MaterialProofRegistry } from '../material-proof';

export type AdmissionRefusalReason =
	| 'invalid-json'
	| 'invalid-format'
	| 'dimension-limit'
	| 'project-mismatch';

export type AdmissionOutcome =
	| { readonly kind: 'admitted'; readonly snapshot: StageReadSnapshot }
	| {
			readonly kind: 'refused';
			readonly reason: AdmissionRefusalReason;
			readonly issues: readonly ProjectIssue[];
	  }
	| {
			readonly kind: 'diagnostics';
			readonly issues: readonly LayoutGeometryIssue[];
	  };

export type AdmissionContext = {
	/** The host session epoch every snapshot it admits belongs to. */
	readonly sessionEpoch: string;
	/** The opaque acceptance revision; fresh for every accepted source. */
	readonly acceptedRevision: AcceptedRevision;
	/** The session-owned proof registry; source admission fills it. */
	readonly materialProofs?: MaterialProofRegistry;
	/**
	 * The working horizon's Level (ML6a), when the caller has a working context.
	 *
	 * The Stage names it, so the domain's datum, active Level and level bounds
	 * are that Level's with its own outline; boot, Preview and the visitor
	 * runtime have no horizon and leave it undefined, which keeps the documented
	 * project datum (the first Level).
	 */
	readonly workingLevelId?: string;
};

const UNIT_DOMAINS: readonly UnitDomain[] = [
	'layout',
	'scene',
	'camera',
	'experience',
	'resources',
];

/**
 * The level datum of one compiled Layout, in project-world meters.
 *
 * The Layout-owned rule, so the Stage and the Scene planners name one datum.
 * A compiled document now carries one datum per Level (ML2), so a caller acting
 * on a working context names that context's Level; a caller without one reads
 * the documented project datum.
 */
export function layoutDatumMeters(geometry: CompiledLayoutGeometry, levelId?: string): number {
	return layoutDatumElevation(geometry, levelId);
}

function unionLevelBounds(
	current: StageLayoutLevelBounds | undefined,
	next: { readonly min: readonly number[]; readonly max: readonly number[] },
): StageLayoutLevelBounds {
	if (current === undefined) {
		return {
			min: [next.min[0]!, next.min[1]!, next.min[2]!],
			max: [next.max[0]!, next.max[1]!, next.max[2]!],
		};
	}
	return {
		min: [
			Math.min(current.min[0], next.min[0]!),
			Math.min(current.min[1], next.min[1]!),
			Math.min(current.min[2], next.min[2]!),
		],
		max: [
			Math.max(current.max[0], next.max[0]!),
			Math.max(current.max[1], next.max[1]!),
			Math.max(current.max[2], next.max[2]!),
		],
	};
}

/**
 * The compiled extent of each authored Level. Objects name their Level in the
 * document while their compiled AABB is world-space, so the ownership join
 * happens here, once, at admission.
 */
function levelBoundsOf(
	layout: ProjectEnvelope['units']['layout']['data'],
	geometry: CompiledLayoutGeometry,
): Readonly<Record<string, StageLayoutLevelBounds>> {
	const bounds: Record<string, StageLayoutLevelBounds> = {};
	const add = (
		levelId: string,
		box: { readonly min: readonly number[]; readonly max: readonly number[] } | null,
	): void => {
		if (box === null) return;
		bounds[levelId] = unionLevelBounds(bounds[levelId], box);
	};
	for (const floor of geometry.floors) add(floor.floorId, floor.bounds3);
	for (const room of geometry.rooms) add(room.floorId, room.bounds3);
	for (const wall of geometry.walls) add(wall.floorId, wall.bounds3);
	for (const region of geometry.regions) add(region.floorId, region.bounds3);
	const objectLevel = new Map(layout.objects.map((object) => [object.id, object.levelId] as const));
	for (const object of geometry.objects) {
		const levelId = objectLevel.get(object.objectId);
		if (levelId !== undefined) add(levelId, object.worldAabb);
	}
	return bounds;
}

function domainOf(
	envelope: ProjectEnvelope,
	sourceContentId: string,
	context: AdmissionContext,
	runtime: UnitRuntimeReady,
): StageDomainRead {
	const unitRevisions = Object.fromEntries(
		UNIT_DOMAINS.map((domain) => [domain, envelope.units[domain].header.contentRevision]),
	) as Record<UnitDomain, string>;
	const levels = envelope.units.layout.data.levels.map((level, index, all) => ({
		id: level.id,
		name: level.name,
		elevationMeters: level.elevation,
		nextElevationMeters: all[index + 1]?.elevation ?? null,
	}));
	return {
		name: envelope.name,
		references: createUnitReadContext({
			envelope,
			acceptedRevision: context.acceptedRevision,
			sourceContentId,
			sessionEpoch: context.sessionEpoch,
			generationId: runtime.generationId,
		}),
		geometry: runtime.geometry,
		layoutLevelId: context.workingLevelId ?? levels[0]!.id,
		levels,
		levelBounds: levelBoundsOf(envelope.units.layout.data, runtime.geometry),
		datumMeters: layoutDatumMeters(runtime.geometry, context.workingLevelId),
		scene: runtime.runtimeScene,
		graph: runtime.graph,
		unitRevisions,
		warnings: runtime.issues.filter((issue) => issue.severity === 'warning'),
		diagnostics: runtime.diagnostics,
		closure: runtime.closure,
	};
}

function snapshotOf(
	envelope: ProjectEnvelope,
	sourceContentId: string,
	canonicalJson: string,
	context: AdmissionContext,
	domain: StageDomainRead,
	generationId: string,
): StageReadSnapshot {
	void canonicalJson;
	return attachUnitStageSource(
		{
			acceptedRevision: context.acceptedRevision,
			sourceContentId,
			canonicalJson,
			sessionEpoch: context.sessionEpoch,
			sourceKind: UNIT_ENVELOPE_SOURCE_KIND,
			sourceVersion: UNIT_ENVELOPE_SOURCE_VERSION,
			compileGeneration: generationId,
			domain,
		},
		envelope,
	);
}

const HOST_SCENE_OPTIONS = CATALOGUE_SCENE_VALIDATION_OPTIONS;

/**
 * The host's catalogue plus this envelope's own approved creator models.
 *
 * The policy belongs here, at the editor's admission door, not in the shared
 * unit runtime: a visitor or release host that calls `prepareUnitRuntime` keeps
 * its own catalogue predicate and therefore refuses an id it cannot deliver.
 */
function sceneOptionsFor(envelope: ProjectEnvelope): typeof HOST_SCENE_OPTIONS {
	const modelIds = new Set(
		envelope.units.resources.data.resources
			.filter((resource) => resource.kind === 'model' && resource.pin !== null)
			.map((resource) => resource.id),
	);
	if (modelIds.size === 0) return HOST_SCENE_OPTIONS;
	const catalogue = HOST_SCENE_OPTIONS.isKnownAssetId;
	return {
		...HOST_SCENE_OPTIONS,
		isKnownAssetId: (assetId: string) => catalogue(assetId) || modelIds.has(assetId),
	};
}

function projectIssues(issues: readonly ShapeIssue[]): ProjectIssue[] {
	return issues.map((issue) => ({ path: issue.path, code: issue.code, message: issue.message }));
}

/**
 * Admit an already-parsed payload.
 *
 * The whole path is one envelope validation plus one unit runtime preparation —
 * never a second decode for the editor.
 */
type PreparedLayout = {
	readonly data: ProjectEnvelope['units']['layout']['data'];
	readonly compiled: {
		readonly geometry: CompiledLayoutGeometryResult['geometry'];
		readonly issues: readonly LayoutGeometryIssue[];
		readonly generationId?: string;
	};
	/** The derivation that compile ran under: a reused result must name it. */
	readonly sampling?: import('@portfolio/layout-core/wall').WallSamplingDerivation;
};

export async function admitSource(
	input: unknown,
	context: AdmissionContext,
	/**
	 * The caller's incremental compile store, if it owns one.
	 *
	 * A Stage lifetime keeps one store and passes it on every admission, so the
	 * compile after an accepted edit rebuilds only the Layout entities that edit
	 * moved. The result is the canonical compiler's own
	 * output; nothing about admission's verdict changes. Boot, Preview and the
	 * visitor runtime pass nothing and keep the cold compile.
	 */
	options: {
		readonly compileSession?: LayoutDocumentCompileSession;
		readonly preparedLayout?: PreparedLayout;
		readonly knownIdentity?: {
			readonly sourceContentId: string;
			readonly canonicalJson: string;
		};
		/**
		 * The runtime this host is already showing, so preparation can reuse the
		 * Scene and navigation values whose authored units did not move.
		 * Only a host that owns a mounted runtime passes it; boot, Preview and the
		 * visitor runtime prepare cold.
		 */
		readonly previousRuntime?: RetainedUnitRuntime;
	} = {},
): Promise<AdmissionOutcome> {
	// Harness-gated stage span (inert without the work observer).
	return measureWorkAsync('admission', () =>
		admitSourceOnce(
			input,
			context,
			options.compileSession,
			options.knownIdentity,
			options.preparedLayout,
			options.previousRuntime,
		),
	);
}

async function admitSourceOnce(
	input: unknown,
	context: AdmissionContext,
	compileSession?: LayoutDocumentCompileSession,
	knownIdentity?: {
		readonly sourceContentId: string;
		readonly canonicalJson: string;
	},
	preparedLayout?: PreparedLayout,
	previousRuntime?: RetainedUnitRuntime,
): Promise<AdmissionOutcome> {
	// Read the envelope once so the host policy can see its model registry before
	// Scene resolution, then prepare **that validated value**: preparation splits
	// into a validating entry point and this validated half, so admission's own
	// validation is not immediately repeated over the same bytes (D.1/H2).
	const read = validateProjectEnvelope(input);
	if (read.success) {
		// A shipped asset's revision is immutable. A cold source whose resolved
		// asset record names another revision is refused before it can replace the
		// open session; the finding comes from the shared envelope closure, so Save,
		// acceptance and release answer the same way.
		const assetRevision = read.closure.filter(
			(finding) => finding.code === 'asset-revision-mismatch',
		);
		if (assetRevision.length > 0) {
			return {
				kind: 'refused',
				reason: 'invalid-format',
				issues: projectIssues(assetRevision),
			};
		}
	}
	if (!read.success) {
		// A source refused only for unsupported dimensions is valid in every other
		// respect. Keep that distinct from a format refusal so the host can show
		// the canonical geometry message rather than "not the current format".
		const reason =
			read.issues.length > 0 &&
			read.issues.every((issue) => issue.code === 'dimension_out_of_range')
				? 'dimension-limit'
				: 'invalid-format';
		return { kind: 'refused', reason, issues: projectIssues(read.issues) };
	}
	// Cold form-heavy opens have two independently bounded reads: strict source
	// validation, then runtime preparation. Give input/paint a task boundary
	// between them rather than joining their CPU work into one long task.
	// Accepted installs already carry knownIdentity and keep their existing path.
	const coldForms =
		knownIdentity === undefined &&
		read.envelope.units.scene.data.entities.filter((entity) => entity.kind === 'form').length >= 32;
	const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
	if (coldForms) await yieldTask();
	const prepared = p2311Measure('admission:runtime', () =>
		prepareValidatedUnitRuntime(
			read,
			sceneOptionsFor(read.envelope),
			preparedLayout &&
				compileSession &&
				// A reused result must name the derivation that produced it.
				sameWallSampling(preparedLayout.sampling, undefined) &&
				areEquivalentLayoutClones(preparedLayout.data, read.envelope.units.layout.data)
				? {
						...compileSession,
						compile: () => ({
							geometry: preparedLayout.compiled.geometry,
							issues: [...preparedLayout.compiled.issues],
							generationId: preparedLayout.compiled.generationId,
						}),
					}
				: compileSession,
			previousRuntime,
		),
	);
	if (prepared.kind === 'rejected') {
		return { kind: 'refused', reason: 'invalid-format', issues: projectIssues(prepared.issues) };
	}
	// Keep runtime preparation separate from digest/Stage installation as well.
	if (coldForms) await yieldTask();
	const envelope = prepared.envelope;
	if (envelope.id !== context.acceptedRevision.projectId) {
		return {
			kind: 'refused',
			reason: 'project-mismatch',
			issues: [
				{
					path: '$.id',
					code: 'project_mismatch',
					message: `the source names project "${envelope.id}", not "${context.acceptedRevision.projectId}"`,
				},
			],
		};
	}
	if (hasBlockingLayoutIssues(prepared.issues)) {
		return {
			kind: 'diagnostics',
			issues: prepared.issues.filter((issue) => issue.severity !== 'warning'),
		};
	}

	// Recipe identities are content digests, so they can only be verified by
	// hashing the canonical bytes asynchronously. That proof is retained for this
	// exact admitted envelope value and is the only source `registerFinish` may
	// trust during synchronous F4 planning.
	const materialProof = await measureWorkAsync('admission:material-proof', () =>
		proofForEnvelope(envelope),
	);
	if (!materialProof.ok) {
		return {
			kind: 'refused',
			reason: 'invalid-format',
			issues: materialProof.issues.map((issue) => ({
				path: issue.path,
				code: issue.code,
				message: issue.action ?? issue.code,
			})),
		};
	}
	context.materialProofs?.remember(materialProof.proof);

	// The canonical form is computed once here: its bytes are both what the content
	// identity describes and what the host records as the accepted baseline. When the
	// Stage acceptance host re-admits a snapshot whose exact `ProjectEnvelope` was
	// just canonicalized and digested by `coordinator.accept`, `knownIdentity` avoids
	// hashing and serializing the identical frozen bytes a second time.
	const sourceContentId = knownIdentity
		? knownIdentity.sourceContentId
		: await measureWorkAsync('admission:digest', () => computeEnvelopeSourceContentId(envelope));
	const canonicalJson = knownIdentity
		? knownIdentity.canonicalJson
		: p2311Measure('admission:serialize', () => serializeValidatedProjectEnvelope(envelope));
	const domain = domainOf(envelope, sourceContentId, context, prepared);
	p2311Measure('admission:freeze', () => {
		sealCompiledLayoutSnapshot(domain.geometry);
		freezeF4Data(domain);
	});
	return {
		kind: 'admitted',
		snapshot: snapshotOf(
			envelope,
			sourceContentId,
			canonicalJson,
			context,
			domain,
			prepared.generationId,
		),
	};
}

/**
 * Admit explicit source JSON (the "open a source JSON" entry).
 *
 * JSON that does not parse is `refused` with `invalid-json` and the parser's own
 * issue — never a silently empty document. Anything that parses goes through the
 * same admission as an in-memory payload, so there is one admission path.
 */
export async function admitSourceJson(
	json: string,
	context: AdmissionContext,
): Promise<AdmissionOutcome> {
	let parsed: unknown;
	try {
		parsed = p2311Measure('admission:parse', () => JSON.parse(json) as unknown);
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Invalid JSON';
		return {
			kind: 'refused',
			reason: 'invalid-json',
			issues: [{ path: '$', code: 'invalid_json', message }],
		};
	}
	return admitSource(parsed, context);
}
