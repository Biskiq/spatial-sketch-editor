import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import type { ReflectionBinding } from './resources/reflection-store';

/** A structural extent; the reflection geometry module owns the builder. */
export type LocalBounds3 = {
	readonly min: readonly [number, number, number];
	readonly max: readonly [number, number, number];
};

export type SurfaceReflection = (surface: LayoutSurfaceRef) => ReflectionBinding | null;

export type EntityReflection = (
	anchor: readonly [number, number, number],
	geometry?: CompiledLayoutGeometry,
	/** The receiver's whole extent; a local reading requires all of it inside. */
	bounds?: LocalBounds3,
) => ReflectionBinding | null;
