/**
 * T2 P6 — the pinned draw roles of the qualified fixture GLBs.
 *
 * A fixture's emitter is one ordinary Point in the same group as one ordinary
 * catalogue model. When that emitter's Shadow is On, the shade and housing
 * occlude the light while the qualified glass and the emitting bulb do not. That
 * rule needs exact geometry identity: display names, material names and traversal
 * order are all unstable, so every draw role is named by the primitive's glTF
 * indices and tied to the exact production pin.
 *
 * The record is content, not authored Scene truth. `fixture-model-parts.test.ts`
 * parses the shipped bytes, recomputes the pin and proves this inventory matches
 * them primitive for primitive. P8 appends each newly accepted pin here.
 *
 * Roles are a closed two-value vocabulary:
 *
 * - `caster` — shade, housing and every opaque body primitive;
 * - `noncaster` — qualified glass, the emitting bulb and every other surface that
 *   must not occlude the light it emits.
 *
 * Every primitive of a pinned GLB is named exactly once. A manifest with a
 * missing, duplicate or unmatchable role is refused at admission and marked
 * unavailable at runtime; it never falls back to a guessed subset.
 */

/** What one pinned GLB primitive does to the emitter's shadow. */
export type FixtureDrawRole = 'caster' | 'noncaster';

/** One pinned primitive, by glTF node/mesh/primitive index. */
export type FixtureDrawPart = {
	/** The glTF node that instances the mesh. */
	readonly node: number;
	readonly mesh: number;
	readonly primitive: number;
	/** The GLB material this primitive draws, for the audit. */
	readonly material: string;
	readonly role: FixtureDrawRole;
};

/** The complete draw-role inventory of one pinned fixture. */
export type FixtureModelParts = {
	readonly assetId: string;
	/** The exact production GLB digest this inventory was measured from. */
	readonly sha256: string;
	readonly parts: readonly FixtureDrawPart[];
	/**
	 * The exact primitives a linked Glow emits on: the emitting bulb or diffuser
	 * the pin admitted, by glTF node/mesh/primitive index.
	 *
	 * Shadow role and emission receiver are different facts. `noncaster` says the
	 * primitive must not occlude its own emitter's light; it does not say the
	 * primitive emits. Only a primitive named here receives the linked emission,
	 * so a qualified glass pane never glows merely because it does not cast.
	 */
	readonly emitting: readonly FixtureDrawPartIdentity[];
};

/** One pinned primitive identity, without its shadow role. */
export type FixtureDrawPartIdentity = {
	readonly node: number;
	readonly mesh: number;
	readonly primitive: number;
};

/**
 * The two shipped pins, measured from the production bytes.
 *
 * Hanging Industrial Lamp: `Cylinder` primitive 0 is the enamel shade and
 * housing (the bulb is not a separate primitive in this derivative), primitive 1
 * is the transmissive diffuser. Lantern Chandelier 01: primitive 0 is the brass
 * frame and panes' housing, primitive 1 is the qualified blended glass, primitive
 * 2 is the emitting bulb.
 */
export const FIXTURE_MODEL_PARTS: readonly FixtureModelParts[] = [
	{
		assetId: 'fixture-hanging-industrial',
		sha256: '6c189036928e0852dcba12376a58a279021eb21799c689da678ead952cc8d01d',
		parts: [
			{
				node: 0,
				mesh: 0,
				primitive: 0,
				material: 'hanging_industrial_lamp',
				role: 'caster',
			},
			{
				node: 0,
				mesh: 0,
				primitive: 1,
				material: 'hanging_industrial_lamp_glass',
				role: 'noncaster',
			},
		],
		// The diffuser is this derivative's emitting surface; its bulb is not a
		// separate primitive.
		emitting: [{ node: 0, mesh: 0, primitive: 1 }],
	},
	{
		assetId: 'fixture-lantern-chandelier-01',
		sha256: '6bdbd824618c21a450340a080edc99535af23456710425641fa8fcf4c3ccb361',
		parts: [
			{
				node: 0,
				mesh: 0,
				primitive: 0,
				material: 'lantern_chandelier_01',
				role: 'caster',
			},
			{
				node: 0,
				mesh: 0,
				primitive: 1,
				material: 'lantern_chandelier_01_glass',
				role: 'noncaster',
			},
			{
				node: 0,
				mesh: 0,
				primitive: 2,
				material: 'lantern_chandelier_01_lamp',
				role: 'noncaster',
			},
		],
		// The bulb emits; the qualified blended glass transmits but does not glow.
		emitting: [{ node: 0, mesh: 0, primitive: 2 }],
	},
	{
		assetId: 'fixture-modern-ceiling-lamp-01',
		sha256: '38f2fd32718a541e727a002b69099e9d26fc665c7000ae52ff7c67005c1bef9d',
		parts: [
			{
				node: 0,
				mesh: 0,
				primitive: 0,
				material: 'modern_ceiling_lamp_01_glass',
				role: 'noncaster',
			},
			{
				node: 0,
				mesh: 0,
				primitive: 1,
				material: 'modern_ceiling_lamp_01',
				role: 'caster',
			},
			{
				node: 0,
				mesh: 0,
				primitive: 2,
				material: 'modern_ceiling_lamp_01',
				role: 'noncaster',
			},
		],
		// The frosted opal globe emits through P7 linked Glow.
		emitting: [{ node: 0, mesh: 0, primitive: 0 }],
	},
];

const BY_ASSET = new Map(FIXTURE_MODEL_PARTS.map((entry) => [entry.assetId, entry]));

/** The qualified inventory for an asset id, or `undefined` for an unqualified model. */
export function fixtureModelParts(assetId: string): FixtureModelParts | undefined {
	return BY_ASSET.get(assetId);
}

/** The exact emitting primitives of one admitted receiver, by identity. */
export function fixtureEmittingParts(
	assetId: string,
): readonly FixtureDrawPartIdentity[] | undefined {
	return BY_ASSET.get(assetId)?.emitting;
}
