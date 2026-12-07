/**
 * Inspection reflections: the analytic P5 field and LF3's transferred local cube.
 *
 * An inspection owns another renderer generation, so it cannot sample the
 * Stage's GPU texture. It leases the exact accepted local product, reads its six
 * scene-linear faces under the inspection request's abort signal, builds its own
 * PMREM in linear light, and binds the result to the metal or polished dielectric
 * swatch. A superseded product, cancelled read or retired inspection session is
 * rejected before a new target is constructed.
 *
 * The swatch sits at the accepted subject anchor. Its local placement is the
 * transferred Room translated by `-anchor`, so the material's box projection and
 * capture-origin direction correspond to the Stage at that anchor.
 */
import {
	CubeReflectionMapping,
	CubeTexture,
	DataTexture,
	HalfFloatType,
	LinearSRGBColorSpace,
	RGBAFormat,
	type Texture,
} from 'three';
import { CubeRenderTarget, PMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import {
	beginLinearCapture,
	restoreRenderer,
	saveRenderer,
} from '../resources/local-reflection-capture-basis';
import { createGpuRetirement } from '../resources/reflection-retirement';
import { createReflectionResourceLedger } from '../resources/reflection-resource-ledger';
import { PMREM_BYTES, PMREM_SCRATCH_BYTES } from '../resources/local-reflection-pmrem';
import { activeLocalReflectionTransfer } from '../resources/local-reflection-transfer';
import {
	createReflectionStore,
	type ReflectionBinding,
	type ReflectionFaces,
	type ReflectionPlacement,
} from '../resources/reflection-store';
import type { InspectionRenderer } from './inspection';
import type { WorldLightSample } from './inspection-world';
import { worldReflectionRequest } from './world-reflection-pmrem';

let localBindingSerial = 0;

function toHalf(value: number): number {
	// Three's target format is half float; a float32 face is not guaranteed to be
	// filterable on every WebGPU adapter, and the PMREM conversion samples it.
	const clamped = Math.max(-65_504, Math.min(65_504, value));
	const asFloat = new Float32Array([clamped]);
	const bits = new Uint32Array(asFloat.buffer)[0]!;
	const sign = (bits >>> 16) & 0x8000;
	const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
	const fraction = bits & 0x7fffff;
	if (exponent <= 0) {
		if (exponent < -10) return sign;
		return sign | ((fraction | 0x800000) >>> (1 - exponent + 13));
	}
	if (exponent >= 0x1f) return sign | 0x7c00;
	// Round-to-nearest, ties away from zero, as the hardware converter does.
	return sign | (exponent << 10) | ((fraction + 0x1000) >>> 13);
}

/** Reflect one packed RGBA face horizontally, row by row. */
function flipFaceX(data: Float32Array, size: number): Float32Array {
	const flipped = new Float32Array(data.length);
	const row = size * 4;
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const from = y * row + x * 4;
			const to = y * row + (size - 1 - x) * 4;
			flipped[to] = data[from]!;
			flipped[to + 1] = data[from + 1]!;
			flipped[to + 2] = data[from + 2]!;
			flipped[to + 3] = data[from + 3]!;
		}
	}
	return flipped;
}

function cubeTextureFromFaces(faces: ReflectionFaces): CubeTexture {
	const images = faces.faces.map((data, face) => {
		// PMREM's cube-UV convention reads the two X faces as horizontal
		// mirrors of the capture camera. The Stage applies that reflection
		// before filtering; the transferred copy must do the same or This World
		// would not carry the Stage's accepted radiance.
		const source = face < 2 ? flipFaceX(data, faces.size) : data;
		const half = new Uint16Array(source.length);
		for (let index = 0; index < source.length; index += 1) half[index] = toHalf(source[index]!);
		const texture = new DataTexture(half, faces.size, faces.size, RGBAFormat, HalfFloatType);
		texture.colorSpace = LinearSRGBColorSpace;
		texture.needsUpdate = true;
		return texture;
	});
	const texture = new CubeTexture(images);
	texture.mapping = CubeReflectionMapping;
	texture.colorSpace = LinearSRGBColorSpace;
	// The faces are already in the uploaded order the capture wrote; a plain
	// CubeTexture would flip Y and swap the two horizontal face layers.
	texture.flipY = false;
	texture.needsUpdate = true;
	return texture;
}

/** Build one PMREM from transferred linear radiance; the caller owns the target. */
function localPmrem(
	renderer: WebGPURenderer,
	faces: ReflectionFaces,
	retire: (release: () => void) => void,
	ledger: ReturnType<typeof createReflectionResourceLedger>,
) {
	const texture = cubeTextureFromFaces(faces);
	const generator = new PMREMGenerator(renderer);
	const saved = saveRenderer(renderer);
	const targetToken = ledger.track(PMREM_BYTES, 'staging', 'inspection PMREM');
	const scratchToken = ledger.track(PMREM_SCRATCH_BYTES, 'scratch', 'inspection PMREM source');
	try {
		// The transfer carries scene-linear radiance. Filter it with the display
		// response disabled, exactly as the Stage's own filter unit does.
		beginLinearCapture(renderer);
		return { target: generator.fromCubemap(texture), targetToken };
	} catch (error) {
		targetToken.release();
		throw error;
	} finally {
		restoreRenderer(renderer, saved);
		// The filter's read of the source faces is submitted work. Retire the
		// generator and CPU upload textures only after that submission completes;
		// disposing them in this turn would destroy a texture still referenced by
		// the queued render pass.
		retire(() => {
			generator.dispose();
			for (const image of texture.image as DataTexture[]) image.dispose();
			texture.dispose();
			scratchToken.release();
		});
	}
}

/** The transferred Room in the swatch's anchor-relative frame. */
function placementAt(
	anchor: readonly [number, number, number],
	faces: Pick<ReflectionFaces, 'box' | 'origin' | 'contentKey'>,
): ReflectionPlacement | null {
	if (faces.box === undefined || faces.origin === undefined) return null;
	const [dx, dy, dz] = anchor;
	const place = (point: readonly [number, number, number]): readonly [number, number, number] => [
		point[0] - dx,
		point[1] - dy,
		point[2] - dz,
	];
	return {
		kind: 'local',
		box: {
			...faces.box,
			center: place(faces.box.center),
			floorElevation: faces.box.floorElevation - dy,
			ceilingElevation: faces.box.ceilingElevation - dy,
		},
		origin: place(faces.origin),
		contentKey: faces.contentKey,
	};
}

export function createInspectionReflections(renderer: InspectionRenderer) {
	const store = createReflectionStore();
	const handles = { interior: store.createHandle(), exterior: store.createHandle() };
	type LocalEntry = {
		readonly texture: Texture;
		readonly box: ReflectionFaces['box'];
		readonly origin: ReflectionFaces['origin'];
		readonly contentKey: string;
		readonly dispose: () => void;
	};
	const ledger = createReflectionResourceLedger();
	const local = new Map<string, LocalEntry>();
	let cachedLocalKey: string | null = null;
	let disposed = false;
	const retirement = createGpuRetirement(renderer as WebGPURenderer);
	const stats = {
		requests: 0,
		localRequests: 0,
		localHits: 0,
		localBuilds: 0,
		localMisses: 0,
		localCancelled: 0,
		localStale: 0,
		localEvictions: 0,
		analyticRequests: 0,
		cached: 0,
		lastKind: null as 'local' | 'analytic' | null,
		lastKey: null as string | null,
		buildMs: 0,
	};
	if (import.meta.env.DEV) {
		(
			globalThis as typeof globalThis & {
				__biskiqInspectionReflection?: () => typeof stats;
			}
		).__biskiqInspectionReflection = () => ({ ...stats, cached: local.size });
	}

	function localBinding(entry: LocalEntry, anchor: readonly [number, number, number]): ReflectionBinding {
		const placement = placementAt(anchor, entry);
		return {
			id: ++localBindingSerial,
			// The transferred faces are a complete local cube, not P5's analytic
			// field: the swatch samples it with local weight and local dielectric
			// admission. The placement is recomputed for this anchor, including a
			// cache hit for the same Room key at a different subject anchor.
			kind: 'local',
			subscribe(update) {
				update({
					texture: entry.texture,
					...(placement === null ? {} : { local: placement }),
				});
				return () => {};
			},
		};
	}

	function retireTarget(target: CubeRenderTarget, token: ReturnType<typeof ledger.track>): void {
		token.transition('pending-retirement');
		retirement.retire(() => {
			target.dispose();
			token.release();
		});
	}

	function evictLocal(): void {
		for (const entry of local.values()) entry.dispose();
		stats.localEvictions += local.size;
		local.clear();
		cachedLocalKey = null;
	}

	return {
		async bindingFor(
			{
				selection,
				source,
				acceptedSkyKey,
				localKey: requestedLocalKey,
			}: NonNullable<WorldLightSample['reflection']>,
			anchor: readonly [number, number, number],
			signal: AbortSignal,
			isCurrent: () => boolean = () => true,
		) {
			if (!('isWebGPURenderer' in renderer) || disposed || signal.aborted || !isCurrent()) return null;
			// DEV isolation: prove which field the swatch carries by dropping the
			// transfer; the analytic selection remains.
			const localKey =
				(globalThis as typeof globalThis & { __biskiqInspectionIgnoreLocal?: boolean })
					.__biskiqInspectionIgnoreLocal === true
					? null
					: requestedLocalKey;
			stats.requests += 1;
			// A transferred capture wins over the analytic field for the same
			// subject; the Stage activated it only for the qualifying Room.
			if (localKey !== null && localKey !== undefined) {
				stats.localRequests += 1;
				stats.lastKey = localKey;
				const transfer = activeLocalReflectionTransfer();
				const cached = local.get(localKey);
				if (cached !== undefined) {
					if (!isCurrent() || transfer === null || transfer.key !== localKey) {
						stats.localStale += 1;
						return null;
					}
					stats.localHits += 1;
					stats.lastKind = 'local';
					return localBinding(cached, anchor);
				}
				if (transfer !== null && transfer.key === localKey) {
					const faces = await transfer.faces(localKey, signal);
					if (disposed || signal.aborted || !isCurrent()) {
						stats.localCancelled += 1;
						return null;
					}
					// The active transfer can advance while the faces are read. A
					// reply for the previous product is rejected before any GPU target
					// is constructed, never merely relabelled.
					if (!isCurrent() || activeLocalReflectionTransfer()?.key !== localKey) {
						stats.localStale += 1;
						return null;
					}
					if (
						faces === null ||
						faces.key !== localKey ||
						faces.contentKey !== localKey.slice('local:'.length)
					) {
						stats.localStale += 1;
						stats.localMisses += 1;
						return null;
					}
					const started = performance.now();
					const built = localPmrem(
						renderer as WebGPURenderer,
						faces,
						(retire) => retirement.retire(retire),
						ledger,
					);
					const target = built.target;
					stats.buildMs += performance.now() - started;
					if (disposed || signal.aborted || !isCurrent()) {
						retireTarget(target, built.targetToken);
						stats.localCancelled += 1;
						return null;
					}
					// Re-check the active transfer after the synchronous build. A
					// generation replacement or a newer product cannot publish this
					// target into the next session.
					if (!isCurrent() || activeLocalReflectionTransfer()?.key !== localKey) {
						retireTarget(target, built.targetToken);
						stats.localStale += 1;
						return null;
					}
					if (cachedLocalKey !== null && cachedLocalKey !== localKey) evictLocal();
					cachedLocalKey = localKey;
					stats.localBuilds += 1;
					stats.lastKind = 'local';
					built.targetToken.transition('active');
					const entry: LocalEntry = {
						texture: target.texture,
						box: faces.box,
						origin: faces.origin,
						contentKey: faces.contentKey,
						dispose: () => retireTarget(target, built.targetToken),
					};
					local.set(localKey, entry);
					return localBinding(entry, anchor);
				}
				stats.localMisses += 1;
			}
			if (selection === null || source === null || disposed || signal.aborted || !isCurrent()) return null;
			stats.analyticRequests += 1;
			stats.lastKind = 'analytic';
			const handle = handles[selection];
			const release = handle.binding.subscribe(() => {});
			handle.request(
				worldReflectionRequest(renderer as WebGPURenderer, source, acceptedSkyKey ?? undefined),
			);
			try {
				await store.settled();
			} finally {
				release();
			}
			if (disposed || signal.aborted || !isCurrent()) return null;
			return handle.binding;
		},
		async dispose() {
			if (disposed) return retirement.settled();
			disposed = true;
			evictLocal();
			store.dispose();
			await retirement.settled();
		},
	};
}
