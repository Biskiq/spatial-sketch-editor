/**
 * T2 P8 — the one Scene support predicate for fixture mounts.
 *
 * Preview, accepted placement and wall-fixture duplication all ask the same
 * question of the same command evidence: can this fixture rest here, and does its
 * body clear everything else? The witness below carries the exact host facets
 * the editor read from the compiled Stage (the emitted Wall side bands, or the
 * nearest overhead host's facets) plus the measured body, the resolved support
 * and the exact revision identities the answer was derived from.
 *
 * The witness is command evidence: it is handed to the planner/preview and
 * re-run at acceptance, but it is never written into Scene source, a copy
 * template or a history payload. The accepted Layout and Scene revisions scope
 * it, so a witness captured against older bytes is refused rather than silently
 * re-aimed at the newer source.
 *
 * Refusal precedence is fixed and each code is typed: stale revisions, then
 * frame/footprint/body validity, then the host contact, then body clearance.
 * Nothing here relaxes a tolerance to admit a fixture that failed its
 * qualification (E17/P7).
 */
import {
	certifyBodyClearance,
	certifyMountFootprint,
	type MountBasis,
	type MountBody,
	type MountFacet,
	type MountFootprint,
	type MountFrame,
	type MountVec3,
} from '@portfolio/layout-core/geometry';

/** The exact accepted revisions a witness was derived from. */
export type SceneFixtureMountRevisions = {
	/** The accepted source content the editor compiled. */
	readonly sourceContentId: string;
	/** The accepted project revision at the press. */
	readonly revisionId: string;
	/** The compiled surface-stage revision the host facets came from. */
	readonly layoutGenerationId: string;
	/** The Scene support generation the placement was resolved under. */
	readonly supportGenerationId: string;
};

/**
 * The resolved support a mount rests on.
 *
 * `overhead` carries the nearest host's own order key and elevation; `floor`
 * carries the support resolved under the pointer (C3). Both are qualified by
 * the support generation, so a choice made against another generation is
 * refused rather than re-resolved.
 */
export type SceneFixtureMountSupport =
	| {
			readonly kind: 'overhead';
			readonly orderKey: string;
			readonly generationId: string;
			readonly elevation: number;
	  }
	| {
			readonly kind: 'floor';
			readonly orderKey: string;
			readonly generationId: string;
			readonly elevation: number;
	  };

/** One fixture mount, as the editor measured and resolved it. */
export type SceneFixtureMountWitness = {
	readonly fixtureId: string;
	readonly basis: MountBasis;
	readonly surface: string;
	readonly frame: MountFrame;
	readonly footprint: MountFootprint;
	readonly body: MountBody;
	/**
	 * The host's own compiled facets: the emitted Wall side bands for a wall
	 * mount, the nearest overhead host's facets for a ceiling mount. Exactly the
	 * union the certified contact is taken from.
	 */
	readonly facets: readonly MountFacet[];
	/** Every compiled floor and overhead facet on every Level, for clearance. */
	readonly levels: readonly MountFacet[];
	readonly contactMinY: number;
	readonly support: SceneFixtureMountSupport | null;
	readonly revisions: SceneFixtureMountRevisions;
};

export type SceneFixtureMountRefusalCode =
	| 'stale-revisions'
	| 'invalid-witness'
	| 'host-does-not-cover'
	| 'body-does-not-clear';

export type SceneFixtureMountQualification =
	| {
			readonly kind: 'certified';
			readonly basis: MountBasis;
			readonly surface: string;
			readonly contactMinY: number;
			readonly coverageMeters2: number;
			readonly witnessCount: number;
			/** Compiled level facets the body had to clear. */
			readonly clearanceWitnesses: number;
	  }
	| {
			readonly kind: 'refused';
			readonly code: SceneFixtureMountRefusalCode;
			readonly message: string;
			readonly at: MountVec3 | null;
			readonly surface: string;
			readonly reason: string;
	  };

function isFiniteRevision(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function finiteFrame(frame: MountFrame): boolean {
	return (
		frame.origin.every(Number.isFinite) &&
		frame.normal.every(Number.isFinite) &&
		frame.tangent.every(Number.isFinite) &&
		frame.up.every(Number.isFinite) &&
		frame.surface.trim().length > 0
	);
}

function refused(
	witness: SceneFixtureMountWitness,
	code: SceneFixtureMountRefusalCode,
	message: string,
	reason: string,
	at: MountVec3 | null,
): SceneFixtureMountQualification {
	return {
		kind: 'refused',
		code,
		message,
		reason,
		at,
		surface: witness.frame.surface,
	};
}

/**
 * Re-run the one support predicate against the witness and the exact revisions
 * the acceptance is installing.
 *
 * `accepted` is optional: the preview calls this on the witness it just built,
 * and acceptance calls it with the revision it is about to write. A witness
 * derived from another revision, source or generation is `stale-revisions`
 * before any geometry is trusted.
 */
export function qualifySceneFixtureMount(
	witness: SceneFixtureMountWitness,
	accepted?: Pick<SceneFixtureMountRevisions, 'sourceContentId' | 'revisionId'> & {
		readonly layoutGenerationId?: string;
	},
): SceneFixtureMountQualification {
	if (accepted !== undefined) {
		if (
			accepted.sourceContentId !== witness.revisions.sourceContentId ||
			accepted.revisionId !== witness.revisions.revisionId ||
			(accepted.layoutGenerationId !== undefined &&
				accepted.layoutGenerationId !== witness.revisions.layoutGenerationId)
		) {
			return refused(
				witness,
				'stale-revisions',
				'The Scene changed since this fixture preview. Preview the placement again.',
				`The witness was prepared for ${witness.revisions.sourceContentId}/${witness.revisions.revisionId}/${witness.revisions.layoutGenerationId} and acceptance is installing ${accepted.sourceContentId}/${accepted.revisionId}/${accepted.layoutGenerationId ?? 'the current Layout'}.`,
				witness.frame.origin,
			);
		}
	}
	if (
		!isFiniteRevision(witness.revisions.sourceContentId) ||
		!isFiniteRevision(witness.revisions.revisionId) ||
		!isFiniteRevision(witness.revisions.layoutGenerationId) ||
		!isFiniteRevision(witness.revisions.supportGenerationId) ||
		!isFiniteRevision(witness.fixtureId)
	) {
		return refused(
			witness,
			'invalid-witness',
			'A fixture mount witness needs non-empty fixture and revision identities.',
			'A command witness identifying no exact revision cannot be qualified.',
			null,
		);
	}
	if (!finiteFrame(witness.frame)) {
		return refused(
			witness,
			'invalid-witness',
			'A fixture mount needs a finite frame.',
			'The measured mount frame is not finite.',
			null,
		);
	}
	if (
		witness.support !== null &&
		(!Number.isFinite(witness.support.elevation) ||
			!isFiniteRevision(witness.support.orderKey) ||
			!isFiniteRevision(witness.support.generationId))
	) {
		return refused(
			witness,
			'invalid-witness',
			'A fixture mount needs a finite, identified support.',
			'The support witness is not finite or has no order key.',
			witness.frame.origin,
		);
	}
	if (witness.facets.length === 0) {
		return refused(
			witness,
			'host-does-not-cover',
			`No compiled facet of "${witness.frame.surface}" can host this fixture.`,
			'The host has no compiled contact facets.',
			witness.frame.origin,
		);
	}

	const coverage = certifyMountFootprint({
		frame: witness.frame,
		footprint: witness.footprint,
		facets: witness.facets,
	});
	if (coverage.kind === 'refused') {
		return {
			kind: 'refused',
			code: 'host-does-not-cover',
			message: coverage.message,
			reason: coverage.code,
			at: coverage.at,
			surface: coverage.surface,
		};
	}

	const clearance = certifyBodyClearance({
		body: witness.body,
		facets: witness.levels,
		contact: {
			surface: witness.frame.surface,
			frame: witness.frame,
			footprint: witness.footprint,
		},
	});
	if (clearance.kind === 'refused') {
		return {
			kind: 'refused',
			code: 'body-does-not-clear',
			message: clearance.message,
			reason: clearance.code,
			at: clearance.at,
			surface: clearance.surface,
		};
	}

	return {
		kind: 'certified',
		basis: coverage.basis,
		surface: coverage.surface,
		contactMinY: coverage.contactMinY,
		coverageMeters2: coverage.coverageMeters2,
		witnessCount: coverage.witnessCount,
		clearanceWitnesses: clearance.witnesses,
	};
}

export type SceneFixtureMountDuplicate =
	| { readonly kind: 'shifted'; readonly witness: SceneFixtureMountWitness }
	| {
			readonly kind: 'refused';
			readonly code: 'degenerate-direction' | 'invalid-distance' | 'missing-host';
			readonly message: string;
	  };

/**
 * Wall fixture duplicate: +0.5 m along the body-local X, projected into the
 * current wall tangent.
 *
 * The body-local X is the frame tangent, so the whole mount frame, footprint
 * and body translate with it. The host facets stay the same compiled facet set
 * (they extend beyond the fixture), and certification re-runs at the translated
 * pose, so a duplicated fixture whose new footprint leaves the host is refused
 * instead of hanging in mid-air.
 */
export function shiftWallFixtureMount(
	witness: SceneFixtureMountWitness,
	meters = 0.5,
): SceneFixtureMountDuplicate {
	if (witness.basis !== 'wall') {
		return {
			kind: 'refused',
			code: 'missing-host',
			message: 'Only a wall fixture duplicates along its wall.',
		};
	}
	if (!Number.isFinite(meters) || meters === 0) {
		return {
			kind: 'refused',
			code: 'invalid-distance',
			message: 'A wall fixture duplicate needs a finite nonzero offset.',
		};
	}
	const tangent = witness.frame.tangent;
	if (!tangent.every(Number.isFinite) || Math.hypot(tangent[0], tangent[1], tangent[2]) <= 1e-9) {
		return {
			kind: 'refused',
			code: 'degenerate-direction',
			message: 'The wall tangent is degenerate; the duplicate has no direction.',
		};
	}
	const origin: MountVec3 = [
		witness.frame.origin[0] + tangent[0] * meters,
		witness.frame.origin[1] + tangent[1] * meters,
		witness.frame.origin[2] + tangent[2] * meters,
	];
	if (!origin.every(Number.isFinite)) {
		return {
			kind: 'refused',
			code: 'degenerate-direction',
			message: 'The translated mount origin is not finite.',
		};
	}
	return {
		kind: 'shifted',
		witness: {
			...witness,
			frame: { ...witness.frame, origin },
			body: {
				...witness.body,
				footprint: witness.body.footprint.map(([x, z]): [number, number] => [
					x + tangent[0] * meters,
					z + tangent[2] * meters,
				]),
			},
			// The shifted fixture rests at the same face but not at the same
			// chainage, so the certified contact point is re-derived by the
			// coverage predicate rather than carried over.
			contactMinY: witness.contactMinY,
		},
	};
}
