/**
 * The live effective cutaway, for consumers that are not Svelte components.
 *
 * The route derives the effective set (classified, minus the selection hosts and
 * the sticky releases, masked by Whole/hold/Plan) and writes it here; the plain
 * pick providers and the Slice's scene predicate read it lazily, on the pointer.
 * One writer, one reader, no second classification — the same shape as
 * `slice-resolved.ts` and `liftedSourcesNow`.
 *
 * Not reactive on purpose: it is read inside a pointer event, never in a template.
 */
import type { CompiledLayoutGeometry, LayoutVec2 } from '@portfolio/layout-core/geometry';

import { cutWallBandsOf } from '../paper-plan';

export type ResolvedCutaway = {
	/** The Walls the Canvas actually cuts (already masked and already closed by D12). */
	readonly wallIds: ReadonlySet<string>;
	/** The horizontal stub top every cut Wall shares. */
	readonly stubTopY: number;
};

let current: ResolvedCutaway | null = null;

/** Called by the route whenever the effective set changes (including to null). */
export function setResolvedCutaway(resolved: ResolvedCutaway | null): void {
	current = resolved;
}

/** The live effective set exactly as the Canvas received it; null when whole. */
export function resolvedCutawayNow(): ResolvedCutaway | null {
	return current;
}

/** One Wall span a cutaway's stub top exposes; the picker turns it into a band. */
export type CutawayCapSpan = {
	readonly startDistance: number;
	readonly endDistance: number;
};

/**
 * The Wall spans the stub's horizontal top exposes (ML6b).
 *
 * A ray that lands on the cap from above selects the Wall, exactly like a ray on
 * the stub's face: these are the spans solid at the stub height, read on the
 * Wall's own base. The band itself is `cutWallBandsOf` — the same compiled
 * centreline and thickness Paper's cut uses — which the picker draws in; nothing
 * is drawn here.
 */
/** A cutaway stub's exposed top, shaped exactly as the Plan picker's flat surface. */
export type CutawayCapSurface = {
	readonly kind: 'flat';
	readonly elevationMeters: number;
	readonly geometry: { readonly kind: 'polygon'; readonly polygon: readonly LayoutVec2[] };
};

/**
 * The cutaway stub's exposed top as pick surfaces.
 *
 * Each band is the same compiled centreline and thickness Paper's cut draws, kept
 * only over the spans solid at the stub height — read on the Wall's own base
 * (ML6b). Nothing is drawn here.
 */
export function cutawayCapSurfacesOf(
	wall: Parameters<typeof cutWallBandsOf>[0],
	matching: CompiledLayoutGeometry['walls'][number]['solidSpans'],
	stubTopY: number,
	baseY: number,
): readonly CutawayCapSurface[] {
	return cutWallBandsOf(wall, cutawayCapSpansOf(matching, stubTopY, baseY)).map((polygon) => ({
		kind: 'flat' as const,
		elevationMeters: stubTopY,
		geometry: { kind: 'polygon' as const, polygon },
	}));
}

/** One Wall span a cutaway's stub top exposes; the picker turns it into a band. */
export function cutawayCapSpansOf(
	matching: CompiledLayoutGeometry['walls'][number]['solidSpans'],
	stubTopY: number,
	baseY: number,
): readonly CutawayCapSpan[] {
	const localStub = stubTopY - baseY;
	return matching
		.filter((span) => span.bottomY <= localStub + 1e-6 && localStub <= span.topY - 1e-6)
		.map((span) => ({ startDistance: span.startDistance, endDistance: span.endDistance }));
}
