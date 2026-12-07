import type { LocalReflectionBox, LocalVec3 } from '../reflection/local-reflection-geometry';

export type LocalCapturePlan = {
	readonly key: string;
	readonly contentKey: string;
	readonly box: LocalReflectionBox;
	readonly origin: LocalVec3;
	readonly far: number;
	readonly originChoice: string;
};

export const LOCAL_REFLECTION_FACE_SIZE = 128;
export const LOCAL_REFLECTION_NEAR = 0.02;
export const LOCAL_REFLECTION_FAR_MARGIN = 1;
/** The six faces in CubeRenderTarget order: +X, −X, +Y, −Y, +Z, −Z. */
export const LOCAL_REFLECTION_FACE_ORDER = ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const;
export type LocalReflectionFace = (typeof LOCAL_REFLECTION_FACE_ORDER)[number];

/** The in-memory transfer an inspection generation rebuilds its own PMREM from. */
export type LocalReflectionFaces = {
	/** The exact installed product key; a mismatched reply is superseded. */
	readonly key: string;
	readonly contentKey: string;
	readonly box: LocalReflectionBox;
	readonly origin: LocalVec3;
	readonly size: number;
	readonly faceOrder: readonly LocalReflectionFace[];
	/** Scene-linear RGBA floats, row-major, one array per face. */
	readonly faces: readonly Float32Array[];
	/** The backend that captured them, for diagnostics and byte expectations. */
	readonly backend: 'webgpu' | 'webgl2';
};
