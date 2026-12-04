/**
 * T2 P7 — the exact admitted linked-Glow receivers.
 *
 * A linked Glow may only be authored on a receiver this build has qualified: a
 * shipped fixture body whose production bytes are pinned by the append-only
 * model ledger. The Scene record names the asset id, never a digest, and one id
 * names one byte revision forever (`shipped-model-pins.ts`), so the id is the
 * pin.
 *
 * This ledger is deliberately part of the project model, not editor content:
 * Scene and Group Library admission are persistence boundaries and must refuse
 * an unqualified receiver even when no Stage is running. `fixture-model-parts`
 * names the same assets' draw roles and emitting primitives, and the content
 * test keeps both records tied to the exact bytes.
 *
 * No name, member order, proximity or generic "non-caster" status admits a
 * receiver: only an entry here does.
 */
import { SHIPPED_MODEL_PINS } from './shipped-model-pins';

/** One receiver's exact production pin. */
export type FixtureGlowReceiver = {
	readonly assetId: string;
	/** Lowercase hex production GLB digest, exactly as the model ledger pins it. */
	readonly sha256: string;
};

/**
 * The admitted receivers, append-only by asset id.
 *
 * P8 appends each newly accepted fixture pin here and to the draw-role
 * inventory together; a receiver is never admitted by changing an existing
 * entry.
 */
export const FIXTURE_GLOW_RECEIVERS: readonly FixtureGlowReceiver[] = Object.freeze([
	{
		assetId: 'fixture-hanging-industrial',
		sha256: SHIPPED_MODEL_PINS['fixture-hanging-industrial'].sha256,
	},
	{
		assetId: 'fixture-lantern-chandelier-01',
		sha256: SHIPPED_MODEL_PINS['fixture-lantern-chandelier-01'].sha256,
	},
	{
		assetId: 'fixture-modern-ceiling-lamp-01',
		sha256: SHIPPED_MODEL_PINS['fixture-modern-ceiling-lamp-01'].sha256,
	},
]);

const BY_ASSET = new Map(FIXTURE_GLOW_RECEIVERS.map((entry) => [entry.assetId, entry]));

/** One admitted receiver's pin, or `null` for a model that cannot own a link. */
export function fixtureGlowReceiverPin(assetId: string): FixtureGlowReceiver | null {
	return BY_ASSET.get(assetId) ?? null;
}

/** Whether this exact asset id is an admitted linked-Glow receiver. */
export function isAdmittedFixtureGlowReceiver(assetId: unknown): assetId is string {
	return typeof assetId === 'string' && BY_ASSET.has(assetId);
}
