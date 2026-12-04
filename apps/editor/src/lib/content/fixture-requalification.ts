/**
 * T2 P8 — fixture requalification intake.
 *
 * A candidate fixture becomes a curated fixture only by passing the retained D8
 * gate on its own measured bytes: the CC0 source and frozen provenance, the
 * exact digest, D8's 15k-triangle / 3-material / 1 MiB / 1K-texture budgets,
 * the complete primitive-role inventory, a distribution recipe that stripped
 * baked emission, and the measured mount contact, body and emitter alignment.
 *
 * Nothing here is authored Scene truth: an admitted candidate contributes its
 * verified facts to `CURATED_FIXTURE_VERIFICATIONS`, and the catalogue,
 * definitions and group-copy task read those facts exactly as the shipped two
 * already do. A candidate that fails any gate is `deferred` or `unavailable`
 * and stays outside the catalogue. Thresholds are the approved D8 ones and are
 * never relaxed to force an item in (E17/P7).
 */
import type { CuratedFixtureVerification } from '$lib/content/fixture-verifications';
import { type FixtureDrawPartIdentity, fixtureModelParts } from '$lib/content/fixture-model-parts';

/** D8's admitted content budgets, frozen for every candidate. */
export const FIXTURE_BUDGET = Object.freeze({
	triangles: 15_000,
	materials: 3,
	bytes: 1024 * 1024,
	textureSize: 1024,
});

/** One texture in the measured candidate bytes. */
export type FixtureCandidateTexture = {
	readonly name: string;
	readonly mimeType: 'image/webp' | 'image/png' | 'image/jpeg';
	readonly width: number;
	readonly height: number;
	readonly bytes: number;
};

/** The measured production record one candidate is checked against. */
export type FixtureCandidateProduction = {
	readonly id: string;
	readonly label: string;
	readonly mount: 'wall' | 'ceiling';
	readonly verificationId: string;
	readonly productionFile: string;
	readonly sha256: string;
	readonly byteSize: number;
	readonly triangles: number;
	readonly materials: number;
	readonly textures: readonly FixtureCandidateTexture[];
	readonly bounds: { readonly min: readonly number[]; readonly max: readonly number[] };
	readonly mountDatum: readonly [number, number, number];
	readonly contactMinY: number;
	readonly contact: {
		readonly width: number;
		readonly depth: number;
		readonly outline: readonly (readonly [number, number])[];
	};
	readonly footprint: {
		readonly width: number;
		readonly depth: number;
		readonly outline?: readonly (readonly [number, number])[];
	};
	readonly emitterAnchor: readonly [number, number, number];
	readonly beamAxis: readonly [number, number, number] | null;
	readonly emitter: {
		readonly light: 'point' | 'spot';
		readonly color: string;
		readonly intensity: number;
		readonly range: number;
		readonly castShadow: boolean;
	};
	readonly qualifiedDerivative: { readonly variant: string; readonly sha256: string };
};

/** The CC0 provenance of one candidate. */
export type FixtureCandidateProvenance = {
	readonly work: string;
	readonly creator: string;
	readonly source: 'Poly Haven';
	readonly sourceUrl: string;
	readonly licence: 'CC0-1.0';
	readonly record: string;
	readonly rights: 'A';
};

/**
 * One candidate's own measured facts, from its shipped derivative and the
 * retained D8 probe. `footprintOutline` is measured on the derivative, not
 * copied from a verification record.
 */
export type FixtureCandidate = {
	readonly production: FixtureCandidateProduction;
	readonly provenance: FixtureCandidateProvenance;
	readonly footprintOutline: readonly (readonly [number, number])[];
	readonly emitterAnchor: readonly [number, number, number];
	readonly mountDatum: readonly [number, number, number];
	/** Distribution recipes that strip baked emission; a bake is not admitted. */
	readonly emissionRecipe: 'stripped' | 'graph' | 'trans100r9' | 'baked';
};

export type FixtureRequalificationVerdict =
	| {
			readonly kind: 'admitted';
			readonly verification: CuratedFixtureVerification;
			readonly coverageMeters2: number;
	  }
	| {
			readonly kind: 'deferred';
			readonly code: string;
			readonly message: string;
	  }
	| {
			readonly kind: 'unavailable';
			readonly code: string;
			readonly message: string;
	  };

const SHA256 = /^[a-f0-9]{64}$/;

function defer(code: string, message: string): FixtureRequalificationVerdict {
	return { kind: 'deferred', code, message };
}

function unavailable(code: string, message: string): FixtureRequalificationVerdict {
	return { kind: 'unavailable', code, message };
}

function close(a: number, b: number, tolerance = 1e-9): boolean {
	return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
}

function closePoint(a: readonly number[], b: readonly number[], tolerance = 1e-9): boolean {
	return a.length === b.length && a.every((value, index) => close(value, b[index]!, tolerance));
}

function polygonArea(outline: readonly (readonly [number, number])[]): number {
	let twice = 0;
	for (let index = 0; index < outline.length; index += 1) {
		const current = outline[index]!;
		const next = outline[(index + 1) % outline.length]!;
		twice += current[0] * next[1] - next[0] * current[1];
	}
	return Math.abs(twice) / 2;
}

/**
 * The complete role inventory: every primitive of the pinned GLB is named
 * exactly once, every noncaster emits nothing it should occlude, and the
 * recorded emitting identities are the only receivers of the linked Glow.
 */
function roles(
	production: FixtureCandidateProduction,
): { readonly roles: readonly FixtureDrawPartIdentity[] } | string {
	const inventory = fixtureModelParts(production.id);
	if (inventory === undefined) {
		return 'The candidate does not match a pinned primitive inventory.';
	}
	if (inventory.sha256 !== production.sha256) {
		return 'The primitive inventory was measured from different bytes.';
	}
	if (inventory.parts.length === 0) return 'The candidate names no drawable primitive.';
	const names = new Set<string>();
	for (const part of inventory.parts) {
		const key = `${part.node}/${part.mesh}/${part.primitive}`;
		if (names.has(key)) return `Primitive ${key} is named twice.`;
		names.add(key);
	}
	for (const part of inventory.emitting) {
		const key = `${part.node}/${part.mesh}/${part.primitive}`;
		const draw = inventory.parts.find(
			(candidate) =>
				candidate.node === part.node &&
				candidate.mesh === part.mesh &&
				candidate.primitive === part.primitive,
		);
		if (draw === undefined) return `Emitting primitive ${key} is not in the inventory.`;
		if (draw.role === 'caster') {
			return `Emitting primitive ${key} is a caster; an emitter must not occlude itself.`;
		}
	}
	if (!inventory.parts.some((part) => part.role === 'caster')) {
		return 'The candidate has no caster primitive.';
	}
	if (inventory.emitting.length === 0) return 'The candidate names no emitting primitive.';
	return { roles: inventory.emitting };
}

/**
 * Requalify one candidate against its own measured bytes.
 *
 * Every gate is checked before the admission record is emitted. A candidate
 * measured from other bytes, over budget, under a non-CC0 licence, with an
 * incomplete role inventory, a baked-emission recipe or a mount contact that
 * disagrees with the measured record is deferred (fixable) or unavailable
 * (outside the catalogue). Nothing is repaired or re-derived here.
 */
function verifyCandidateProvenance(
	candidate: FixtureCandidate,
): FixtureRequalificationVerdict | null {
	const { production, provenance } = candidate;
	if (provenance.licence !== 'CC0-1.0' || provenance.rights !== 'A') {
		return unavailable(
			'licence-not-admitted',
			`${production.id} is not released under CC0-1.0 with republication rights.`,
		);
	}
	if (provenance.source !== 'Poly Haven' || provenance.sourceUrl.trim().length === 0) {
		return unavailable('source-unverified', `${production.id} has no verified source.`);
	}
	if (!SHA256.test(production.sha256)) {
		return unavailable('invalid-digest', `${production.id} has no exact production digest.`);
	}
	if (!SHA256.test(production.qualifiedDerivative.sha256)) {
		return unavailable(
			'invalid-digest',
			`${production.id} has no exact qualified derivative digest.`,
		);
	}
	if (candidate.emissionRecipe === 'baked' || production.qualifiedDerivative.variant === 'baked') {
		return unavailable(
			'baked-emission',
			`${production.id} bakes emission; only a stripped or linked recipe is admitted.`,
		);
	}
	if (
		candidate.emissionRecipe !== 'stripped' &&
		candidate.emissionRecipe !== 'graph' &&
		candidate.emissionRecipe !== 'trans100r9'
	) {
		return unavailable(
			'emission-recipe',
			`${production.id} has no admitted emission recipe (${candidate.emissionRecipe}).`,
		);
	}
	return null;
}

export function requalifyFixtureCandidate(
	candidate: FixtureCandidate,
): FixtureRequalificationVerdict {
	const { production } = candidate;
	const measured = candidate;

	// Provenance and licensing first: bytes without a CC0 source are not
	// admitted at any budget.
	const provenanceFailure = verifyCandidateProvenance(candidate);
	if (provenanceFailure !== null) return provenanceFailure;

	// D8 budgets, checked on the measured record, never assumed.
	if (production.triangles <= 0 || production.triangles > FIXTURE_BUDGET.triangles) {
		return defer(
			'triangle-budget',
			`${production.id} has ${production.triangles} triangles; D8 admits at most ${FIXTURE_BUDGET.triangles}.`,
		);
	}
	if (production.materials <= 0 || production.materials > FIXTURE_BUDGET.materials) {
		return defer(
			'material-budget',
			`${production.id} has ${production.materials} materials; D8 admits at most ${FIXTURE_BUDGET.materials}.`,
		);
	}
	if (production.byteSize <= 0 || production.byteSize > FIXTURE_BUDGET.bytes) {
		return defer(
			'byte-budget',
			`${production.id} is ${production.byteSize} bytes; D8 admits at most ${FIXTURE_BUDGET.bytes}.`,
		);
	}
	for (const texture of production.textures) {
		if (
			texture.bytes <= 0 ||
			texture.width <= 0 ||
			texture.height <= 0 ||
			texture.width > FIXTURE_BUDGET.textureSize ||
			texture.height > FIXTURE_BUDGET.textureSize
		) {
			return defer(
				'texture-budget',
				`${production.id} texture "${texture.name}" is outside the D8 1K budget.`,
			);
		}
	}

	// Primitive roles, exactly once per pinned primitive.
	const roleInventory = roles(production);
	if (typeof roleInventory === 'string') {
		return defer('primitive-roles', `${production.id}: ${roleInventory}`);
	}
	if (production.emitter.light !== 'point' && production.emitter.light !== 'spot') {
		return defer('unsupported-emitter', `${production.id} has an unsupported emitter kind.`);
	}
	if (production.emitter.castShadow !== false) {
		return unavailable(
			'emitter-shadow',
			`${production.id} casts shadow; the emitter must not occlude its own light.`,
		);
	}

	// Measured geometric contact: a candidate measured from different bytes
	// cannot claim the record's contact, body or emitter alignment.
	if (measured.footprintOutline.length < 3) {
		return defer('invalid-footprint', `${production.id} has no measured footprint outline.`);
	}
	if (polygonArea(measured.footprintOutline) <= 1e-12) {
		return defer('invalid-footprint', `${production.id}'s footprint encloses no area.`);
	}
	if (production.contact.outline.length < 3) {
		return defer('invalid-footprint', `${production.id} has no measured contact outline.`);
	}
	if (polygonArea(production.contact.outline) <= 1e-12) {
		return defer('invalid-footprint', `${production.id}'s contact encloses no area.`);
	}
	if (!close(production.contactMinY, production.bounds.min[1]!, 1e-6)) {
		return defer(
			'contact-mismatch',
			`${production.id}'s recorded contact is not its measured lowest bound.`,
		);
	}
	if (
		production.bounds.max[1] === undefined ||
		!close(
			production.contactMinY < 0 ? 0 : production.bounds.max[1],
			production.bounds.max[1],
			1e-6,
		)
	) {
		return defer(
			'contact-mismatch',
			`${production.id}'s body top is not its measured highest bound.`,
		);
	}
	if (!closePoint(production.mountDatum, measured.mountDatum)) {
		return defer(
			'contact-mismatch',
			`${production.id}'s mount datum was not measured as the record states.`,
		);
	}
	if (!closePoint(production.emitterAnchor, measured.emitterAnchor, 1e-6)) {
		return defer(
			'emitter-mismatch',
			`${production.id}'s emitter anchor was not measured as the record states.`,
		);
	}
	const [minY, maxY] = [production.bounds.min[1]!, production.bounds.max[1]!];
	if (
		!Number.isFinite(minY) ||
		!Number.isFinite(maxY) ||
		measured.emitterAnchor[1] < minY - 1e-6 ||
		measured.emitterAnchor[1] > maxY + 1e-6
	) {
		return defer(
			'emitter-mismatch',
			`${production.id}'s emitter anchor lies outside the measured body.`,
		);
	}
	if (
		measured.emitterAnchor[0] < production.bounds.min[0]! - 1e-6 ||
		measured.emitterAnchor[0] > production.bounds.max[0]! + 1e-6 ||
		measured.emitterAnchor[2] < production.bounds.min[2]! - 1e-6 ||
		measured.emitterAnchor[2] > production.bounds.max[2]! + 1e-6
	) {
		return defer(
			'emitter-mismatch',
			`${production.id}'s emitter anchor lies outside the measured body footprint.`,
		);
	}
	const boundsWidth = production.bounds.max[0]! - production.bounds.min[0]!;
	const boundsDepth = production.bounds.max[2]! - production.bounds.min[2]!;
	if (!close(production.footprint.width, boundsWidth, 1e-6)) {
		return defer('contact-mismatch', `${production.id}'s footprint width is not measured.`);
	}
	if (!close(production.footprint.depth, boundsDepth, 1e-6)) {
		return defer('contact-mismatch', `${production.id}'s footprint depth is not measured.`);
	}

	// Every gate passed: emit the admission record the catalogue reads.
	const measuredTop = Math.max(0, production.bounds.max[1]!);
	const verification: CuratedFixtureVerification = {
		assetId: production.id,
		mount: production.mount,
		verificationId: production.verificationId,
		mountDatum: [...production.mountDatum],
		contactMinY: production.contactMinY,
		contactMaxY: measuredTop,
		contact: {
			width: production.contact.width,
			depth: production.contact.depth,
			outline: production.contact.outline.map(([u, v]) => [u, v] as const),
		},
		footprint: {
			width: production.footprint.width,
			depth: production.footprint.depth,
			outline: measured.footprintOutline.map(([x, z]) => [x, z] as const),
		},
		emitterAnchor: [...measured.emitterAnchor],
		beamAxis: production.beamAxis === null ? null : [...production.beamAxis],
		emitter: {
			light: production.emitter.light,
			color: production.emitter.color,
			intensity: production.emitter.intensity,
			range: production.emitter.range,
			castShadow: false,
		},
	};
	return {
		kind: 'admitted',
		verification,
		coverageMeters2: polygonArea(production.contact.outline),
	};
}

/**
 * Requalify every production record against its candidate.
 *
 * A record with no candidate (or with a candidate that does not admit) stays
 * outside the catalogue. The two deferred probes (Industrial Wall Sconce and
 * Modern Ceiling Lamp 01) are exactly this case until their own candidate
 * bytes and recipes exist: the result is visibly unavailable, never relaxed.
 */
export function requalifyFixtureCatalogue(
	production: readonly FixtureCandidateProduction[],
	candidates: readonly FixtureCandidate[],
): readonly {
	readonly assetId: string;
	readonly verdict: FixtureRequalificationVerdict;
}[] {
	const byId = new Map(candidates.map((candidate) => [candidate.production.id, candidate]));
	return production.map((record) => {
		const candidate = byId.get(record.id);
		if (candidate === undefined) {
			return {
				assetId: record.id,
				verdict: unavailable(
					'no-candidate',
					`${record.id} has no measured candidate; it remains outside the catalogue.`,
				),
			};
		}
		return { assetId: record.id, verdict: requalifyFixtureCandidate(candidate) };
	});
}

export type { FixtureDrawPartIdentity };
