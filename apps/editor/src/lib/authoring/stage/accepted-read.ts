/** Common accepted Stage read boundary. No current-format source dependency. */
import type { CompiledLayoutGeometry, LayoutGeometryIssue } from '@portfolio/layout-core/geometry';
import type { AcceptedRevision, ReferenceReadContext } from '@portfolio/project-model/references';
import type { RuntimeScene, NavigationGraph } from '@portfolio/project-model/scene';
import type {
	EnvelopeClosureFinding,
	EnvelopeDiagnostic,
	UnitDomain,
} from '@portfolio/project-model/units';

/** One Level the admitted Layout actually has, in the ML1 schema's order. */
export type StageLayoutLevel = {
	readonly id: string;
	readonly name: string;
	/** World elevation of the Level's floor datum, metres. */
	readonly elevationMeters: number;
	/** World elevation of the next Level's datum, or null for the top Level. */
	readonly nextElevationMeters: number | null;
};

/** One Level's compiled world bounds, used for destination-specific Fit. */
export type StageLayoutLevelBounds = {
	readonly min: [number, number, number];
	readonly max: [number, number, number];
};

/** The domain read access a Stage snapshot publishes. Immutable by construction. */
export type StageDomainRead = {
	/** F.1 resolvers bound to this exact accepted identity, independent of encoding. */
	readonly references: ReferenceReadContext;
	readonly name: string;
	/** Canonical compiled Layout through the one shared geometry core. */
	readonly geometry: CompiledLayoutGeometry;
	/**
	 * The authored Layout level id: the canonical `layout-location` qualification
	 * every F.1 Layout reference is resolved against. It is a read of the admitted
	 * source, never a second authority — compiled `floors` may be empty (a source
	 * with objects and no enclosure) while the authored level still exists.
	 */
	readonly layoutLevelId: string;
	/**
	 * The admitted Layout's Levels, ascending by datum. The working horizon and
	 * every Level-scoped candidate set read this one authority; the host never
	 * invents a Level the source does not have.
	 */
	readonly levels: readonly StageLayoutLevel[];
	/**
	 * Compiled bounds per Level, keyed by the same ids as `levels`. A Level with
	 * no compiled record is absent: the destination is empty, never the whole
	 * document's extent.
	 */
	readonly levelBounds?: Readonly<Record<string, StageLayoutLevelBounds>>;
	/** The evaluated level datum in project-world meters. */
	readonly datumMeters: number;
	/** The resolved runtime Scene. */
	readonly scene: RuntimeScene;
	/** The visitor-equivalent navigation graph, built from the Camera unit. */
	readonly graph: NavigationGraph;
	/**
	 * Each unit's own content revision. An exact F.1 reference to a Layout, Scene,
	 * Camera or Experience subject names its owning unit's revision, not the
	 * envelope-wide digest: one unit changing must not invalidate another's
	 * references.
	 */
	readonly unitRevisions: Readonly<Record<UnitDomain, string>>;
	/** Non-blocking compiler warnings, retained for diagnostics disclosure. */
	readonly warnings: readonly LayoutGeometryIssue[];
	/**
	 * Repairable authored bindings this exact source does not resolve. They are
	 * disclosure only: admission and editing may proceed, and the validator's
	 * identity is preserved rather than repaired by the host.
	 */
	readonly diagnostics: readonly EnvelopeDiagnostic[];
	/**
	 * Executable resource requirements this exact source cannot satisfy. The
	 * source is admitted for reading, but F4 acceptance, Save and release refuse
	 * it; the host must disclose why execution is unavailable.
	 */
	readonly closure: readonly EnvelopeClosureFinding[];
};

/**
 * `StageReadSnapshot` — the source-independent validated read facade the Stage
 * mounts. Field names follow the `AcceptedSnapshot@1` (accepted revision,
 * source-content identity, admitted source kind/version, domain read access), so
 * F4's accepted snapshot and this facade share one vocabulary.
 */
export type StageReadSnapshot = {
	readonly acceptedRevision: AcceptedRevision;
	readonly sourceContentId: string;
	/**
	 * The canonical source bytes the content identity describes.
	 *
	 * One canonicalization produces both fields, so a host that starts an acceptance
	 * history from this snapshot records exactly the bytes the F4 adapter will
	 * re-admit on Undo: a history state whose canonical JSON came from a different
	 * serializer would be refused as "not the exact recorded source".
	 */
	readonly canonicalJson: string;
	/** Host session lifetime guard; separate from the acceptance revision. */
	readonly sessionEpoch: string;
	readonly sourceKind: string;
	readonly sourceVersion: number;
	/** Opaque compile/representation generation every fragment carries. */
	readonly compileGeneration: string;
	readonly domain: StageDomainRead;
};
