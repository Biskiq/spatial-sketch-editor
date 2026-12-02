import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import type { ReflectionBinding } from './resources/reflection-store';

export type SurfaceReflection = (surface: LayoutSurfaceRef) => ReflectionBinding | null;

export type EntityReflection = (
	anchor: readonly [number, number, number],
	geometry?: CompiledLayoutGeometry,
) => ReflectionBinding | null;
