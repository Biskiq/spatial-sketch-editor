/**
 * G4 Stage 6b WS4a · explicit dependency proofs for retained products.
 *
 * A retained physical product is reusable only when a verified proof shows
 * that every physical input that produced it is unchanged. A missing,
 * malformed or mismatched proof invalidates. Dependencies are classified by
 * what they invalidate:
 *
 * - physical transport product: accepted epoch, optical capture dependency,
 *   source key (sky, time, weather/fog, punctual lights and gains), surface
 *   response (shading) key, and the explicit execution route;
 * - receiver geometry: epoch, scene geometry digest and receiver build budget;
 * - presentation/scheduling only: camera, view, surface, grading, D1 serial and
 *   D1 settle state. These never invalidate the physical product.
 */
import { freezeContract } from './contract';

export const G4_LIFECYCLE_DEPENDENCY_CONTRACT = 'g4-lifecycle-dependencies/v1' as const;

export type CausticRoute = 'd1-coupled' | 'studio-no-d1';

export type CausticTransportDependencies = {
	readonly epoch: string;
	readonly capture: string;
	readonly route: CausticRoute;
	/** D1/G4 settled source key: sky, time, weather/fog, punctual lights and gains. */
	readonly sources: string;
	/** Surface response table key: reflectance (rho) and specular parameters. */
	readonly shading: string;
};

export type ReceiverGeometryDependencies = {
	readonly epoch: string;
	readonly sceneDigest: string;
	readonly patchSizeM: number;
	readonly cellSizeM: number;
	readonly maxLeaves: number;
};

export type DependencyArtifact = 'caustic-product' | 'receiver-geometry';

export type DependencyProof = {
	readonly contract: typeof G4_LIFECYCLE_DEPENDENCY_CONTRACT;
	readonly artifact: DependencyArtifact;
	readonly key: string;
	readonly priorKey: string | null;
	readonly currentKey: string;
	readonly verified: boolean;
	readonly matched: readonly string[];
	readonly changed: readonly string[];
	readonly outcome: 'reusable' | 'invalidate';
	readonly reason: string;
};

export type DependencyProofResult = {
	readonly outcome: 'reusable' | 'invalidate';
	readonly proof: DependencyProof;
	readonly changed: readonly string[];
};

export type RetainedDependency<D> = {
	readonly key: string;
	readonly dependencies?: D;
};

export type LifecycleTransitionState = {
	/** False once the accepted optical capture dependency is gone. */
	readonly captureAvailable: boolean;
	readonly epochCurrent: boolean;
	/** Key of the retained product, when one exists. */
	readonly priorKey: string | null;
	/** Physical dependency key for the current inputs, or null when unavailable. */
	readonly currentKey: string | null;
};

export type LifecycleDecision = {
	/** Retain keeps a valid physical product while presentation is withheld. */
	readonly product: 'reuse' | 'invalidate' | 'retain';
	readonly presentation: 'revalidate' | 'withhold';
	readonly reason: string;
	readonly proof: DependencyProof | null;
};

const CAUSTIC_FIELDS = ['epoch', 'capture', 'route', 'sources', 'shading'] as const;
const GEOMETRY_FIELDS = ['epoch', 'sceneDigest', 'patchSizeM', 'cellSizeM', 'maxLeaves'] as const;

type CausticField = (typeof CAUSTIC_FIELDS)[number];
type GeometryField = (typeof GEOMETRY_FIELDS)[number];

function nonEmpty(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function validCausticDependencies(
	dependencies: unknown,
): dependencies is CausticTransportDependencies {
	if (typeof dependencies !== 'object' || dependencies === null) return false;
	const value = dependencies as Partial<Record<keyof CausticTransportDependencies, unknown>>;
	return (
		nonEmpty(value.epoch) &&
		nonEmpty(value.capture) &&
		(value.route === 'd1-coupled' || value.route === 'studio-no-d1') &&
		nonEmpty(value.sources) &&
		nonEmpty(value.shading)
	);
}

function validGeometryDependencies(
	dependencies: unknown,
): dependencies is ReceiverGeometryDependencies {
	if (typeof dependencies !== 'object' || dependencies === null) return false;
	const value = dependencies as Partial<Record<keyof ReceiverGeometryDependencies, unknown>>;
	return (
		nonEmpty(value.epoch) &&
		nonEmpty(value.sceneDigest) &&
		typeof value.patchSizeM === 'number' &&
		Number.isFinite(value.patchSizeM) &&
		value.patchSizeM > 0 &&
		typeof value.cellSizeM === 'number' &&
		Number.isFinite(value.cellSizeM) &&
		value.cellSizeM > 0 &&
		typeof value.maxLeaves === 'number' &&
		Number.isInteger(value.maxLeaves) &&
		value.maxLeaves > 0
	);
}

function safeCausticTransportKey(dependencies: CausticTransportDependencies): string {
	try {
		return causticTransportKey(dependencies);
	} catch {
		return JSON.stringify(['malformed', null, null]);
	}
}

function safeReceiverGeometryKey(dependencies: ReceiverGeometryDependencies): string {
	try {
		return receiverGeometryKey(dependencies);
	} catch {
		return JSON.stringify(['malformed-geometry', null, null, null, null]);
	}
}

/**
 * Scope of the physical transport product: accepted epoch, optical capture
 * dependency and the explicit execution route. Kept as its own JSON array so
 * stored revisions remain `[scope, sources, shading]`.
 */
export function causticTransportScope(dependencies: CausticTransportDependencies): string {
	return JSON.stringify([dependencies.epoch, dependencies.capture, dependencies.route]);
}

/** Canonical key of the physical caustic transport product. */
export function causticTransportKey(dependencies: CausticTransportDependencies): string {
	return JSON.stringify([
		causticTransportScope(dependencies),
		dependencies.sources,
		dependencies.shading,
	]);
}

/** Canonical key of the receiver geometry for one geometry epoch and budget. */
export function receiverGeometryKey(dependencies: ReceiverGeometryDependencies): string {
	return JSON.stringify([
		dependencies.epoch,
		dependencies.sceneDigest,
		dependencies.patchSizeM,
		dependencies.cellSizeM,
		dependencies.maxLeaves,
	]);
}

function matchedFields<F extends string>(
	fields: readonly F[],
	changed: readonly F[],
): readonly F[] {
	return fields.filter((field) => !changed.includes(field));
}

/** Fresh proof bound to a newly published product: its inputs produced this key. */
export function bindCausticProductDependencies(
	dependencies: CausticTransportDependencies,
): DependencyProof {
	const key = safeCausticTransportKey(dependencies);
	if (!validCausticDependencies(dependencies)) {
		return freezeContract({
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact: 'caustic-product',
			key,
			priorKey: null,
			currentKey: key,
			verified: false,
			matched: [],
			changed: [...CAUSTIC_FIELDS],
			outcome: 'invalidate',
			reason: 'malformed-dependency',
		});
	}
	return freezeContract({
		contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
		artifact: 'caustic-product',
		key,
		priorKey: key,
		currentKey: key,
		verified: true,
		matched: CAUSTIC_FIELDS,
		changed: [],
		outcome: 'reusable',
		reason: 'published-bound-to-dependencies',
	});
}

/** Fresh proof bound to a retained deterministic refusal (absent or withheld). */
export function bindCausticOutcomeDependencies(
	dependencies: CausticTransportDependencies,
): DependencyProof {
	const key = safeCausticTransportKey(dependencies);
	if (!validCausticDependencies(dependencies)) {
		return freezeContract({
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact: 'caustic-product',
			key,
			priorKey: null,
			currentKey: key,
			verified: false,
			matched: [],
			changed: [...CAUSTIC_FIELDS],
			outcome: 'invalidate',
			reason: 'malformed-dependency',
		});
	}
	return freezeContract({
		contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
		artifact: 'caustic-product',
		key,
		priorKey: key,
		currentKey: key,
		verified: true,
		matched: CAUSTIC_FIELDS,
		changed: [],
		outcome: 'reusable',
		reason: 'refusal-bound-to-dependencies',
	});
}

/** Fresh proof bound to a newly built receiver geometry. */
export function bindReceiverGeometryDependencies(
	dependencies: ReceiverGeometryDependencies,
): DependencyProof {
	const key = safeReceiverGeometryKey(dependencies);
	if (!validGeometryDependencies(dependencies)) {
		return freezeContract({
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact: 'receiver-geometry',
			key,
			priorKey: null,
			currentKey: key,
			verified: false,
			matched: [],
			changed: [...GEOMETRY_FIELDS],
			outcome: 'invalidate',
			reason: 'malformed-dependency',
		});
	}
	return freezeContract({
		contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
		artifact: 'receiver-geometry',
		key,
		priorKey: key,
		currentKey: key,
		verified: true,
		matched: GEOMETRY_FIELDS,
		changed: [],
		outcome: 'reusable',
		reason: 'built-bound-to-dependencies',
	});
}

export function proveCausticProductReuse(
	prior: RetainedDependency<CausticTransportDependencies> | null,
	current: CausticTransportDependencies,
): DependencyProofResult {
	const currentKey = safeCausticTransportKey(current);
	const artifact: DependencyArtifact = 'caustic-product';
	if (!validCausticDependencies(current)) {
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey: prior?.key ?? null,
			currentKey,
			verified: false,
			matched: [],
			changed: [...CAUSTIC_FIELDS],
			outcome: 'invalidate',
			reason: 'malformed-dependency',
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed: proof.changed });
	}
	if (!prior) {
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey: null,
			currentKey,
			verified: false,
			matched: [],
			changed: [...CAUSTIC_FIELDS],
			outcome: 'invalidate',
			reason: 'no-retained-product',
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed: proof.changed });
	}
	if (
		prior.dependencies === undefined ||
		!validCausticDependencies(prior.dependencies) ||
		safeCausticTransportKey(prior.dependencies) !== prior.key
	) {
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey: prior.key,
			currentKey,
			verified: false,
			matched: [],
			changed: [...CAUSTIC_FIELDS],
			outcome: 'invalidate',
			reason: 'unverified-prior-proof',
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed: proof.changed });
	}
	const priorKey = prior.key;
	if (priorKey !== currentKey) {
		const changed: CausticField[] = [];
		for (const field of CAUSTIC_FIELDS)
			if (prior.dependencies[field] !== current[field]) changed.push(field);
		if (changed.length === 0) changed.push(...(CAUSTIC_FIELDS as readonly CausticField[]));
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey,
			currentKey,
			verified: false,
			matched: matchedFields(CAUSTIC_FIELDS, changed),
			changed,
			outcome: 'invalidate',
			reason: `changed:${changed.join(',')}`,
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed });
	}
	const proof: DependencyProof = {
		contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
		artifact,
		key: currentKey,
		priorKey,
		currentKey,
		verified: true,
		matched: CAUSTIC_FIELDS,
		changed: [],
		outcome: 'reusable',
		reason: 'unchanged-physical-dependencies',
	};
	return freezeContract({ outcome: 'reusable' as const, proof, changed: proof.changed });
}

export function proveReceiverGeometryReuse(
	prior: RetainedDependency<ReceiverGeometryDependencies> | null,
	current: ReceiverGeometryDependencies,
): DependencyProofResult {
	const currentKey = safeReceiverGeometryKey(current);
	const artifact: DependencyArtifact = 'receiver-geometry';
	if (!validGeometryDependencies(current)) {
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey: prior?.key ?? null,
			currentKey,
			verified: false,
			matched: [],
			changed: [...GEOMETRY_FIELDS],
			outcome: 'invalidate',
			reason: 'malformed-dependency',
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed: proof.changed });
	}
	if (!prior) {
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey: null,
			currentKey,
			verified: false,
			matched: [],
			changed: [...GEOMETRY_FIELDS],
			outcome: 'invalidate',
			reason: 'no-retained-geometry',
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed: proof.changed });
	}
	if (
		prior.dependencies === undefined ||
		!validGeometryDependencies(prior.dependencies) ||
		safeReceiverGeometryKey(prior.dependencies) !== prior.key
	) {
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey: prior.key,
			currentKey,
			verified: false,
			matched: [],
			changed: [...GEOMETRY_FIELDS],
			outcome: 'invalidate',
			reason: 'unverified-prior-proof',
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed: proof.changed });
	}
	const priorKey = prior.key;
	if (priorKey !== currentKey) {
		const changed: GeometryField[] = [];
		for (const field of GEOMETRY_FIELDS)
			if (prior.dependencies[field] !== current[field]) changed.push(field);
		if (changed.length === 0) changed.push(...(GEOMETRY_FIELDS as readonly GeometryField[]));
		const proof: DependencyProof = {
			contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			artifact,
			key: currentKey,
			priorKey,
			currentKey,
			verified: false,
			matched: matchedFields(GEOMETRY_FIELDS, changed),
			changed,
			outcome: 'invalidate',
			reason: `changed:${changed.join(',')}`,
		};
		return freezeContract({ outcome: 'invalidate' as const, proof, changed });
	}
	const proof: DependencyProof = {
		contract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
		artifact,
		key: currentKey,
		priorKey,
		currentKey,
		verified: true,
		matched: GEOMETRY_FIELDS,
		changed: [],
		outcome: 'reusable',
		reason: 'unchanged-geometry-dependencies',
	};
	return freezeContract({ outcome: 'reusable' as const, proof, changed: proof.changed });
}

/**
 * Classify one lifecycle transition from explicit proof inputs. Physical
 * dependency changes invalidate the product; a transient lack of physical
 * inputs (a D1 transition) retains it while presentation fails closed;
 * presentation-only changes revalidate the retained product.
 */
export function classifyLifecycleTransition(state: LifecycleTransitionState): LifecycleDecision {
	if (!state.captureAvailable) {
		return freezeContract({
			product: 'invalidate' as const,
			presentation: 'withhold' as const,
			reason: 'capture-unavailable',
			proof: null,
		});
	}
	if (state.currentKey === null) {
		if (state.priorKey !== null) {
			return freezeContract({
				product: 'retain' as const,
				presentation: 'withhold' as const,
				reason: 'transient-input-unavailable-retain-product',
				proof: null,
			});
		}
		return freezeContract({
			product: 'invalidate' as const,
			presentation: 'withhold' as const,
			reason: 'no-retained-product-and-no-current-inputs',
			proof: null,
		});
	}
	if (!state.epochCurrent) {
		return freezeContract({
			product: 'invalidate' as const,
			presentation: 'withhold' as const,
			reason: 'epoch-not-current',
			proof: null,
		});
	}
	if (state.priorKey === null) {
		return freezeContract({
			product: 'invalidate' as const,
			presentation: 'withhold' as const,
			reason: 'no-retained-product',
			proof: null,
		});
	}
	if (state.priorKey === state.currentKey) {
		return freezeContract({
			product: 'reuse' as const,
			presentation: 'revalidate' as const,
			reason: 'unchanged-physical-dependencies',
			proof: null,
		});
	}
	return freezeContract({
		product: 'invalidate' as const,
		presentation: 'withhold' as const,
		reason: 'physical-dependencies-changed',
		proof: null,
	});
}
