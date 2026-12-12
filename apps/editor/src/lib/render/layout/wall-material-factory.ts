import type { SurfaceReflection } from '../reflection-bindings';
import type { ReflectionBinding } from '../resources/reflection-store';
import { getMaterial } from '$lib/content/materials';
import { applyTreatment } from '$lib/render/materials/treatment';
import type { WallMeshMaterialFactory } from '$lib/render/wall-geometry-adapter';
import type { MaterialStore, MaterialTextureMaps } from '$lib/render/resources/material-store';
import type { TextureLoadScope } from '$lib/render/resources/texture-store';
import {
	acquireEffectiveVariant,
	effectiveTextureVariantKey,
	loadEffectiveTextures,
	releaseEffectiveVariant,
} from '$lib/render/resources/texture-store';
import type { SceneSurfaceLook, SceneSurfaceLookResolver } from './surface-look';
import {
	type MaterialTextureSlotKey,
	type MaterialTreatment,
	type StandardMaterialDescriptor,
} from '$lib/render/resources/material-descriptor';
import { materialKey } from '$lib/render/resources/material-key';
import {
	applyLinkedEmission,
	emissionChanged,
	type EmissiveMaterial,
} from '$lib/render/resources/finish-sampling';
import { surfaceKey, type LayoutWallSide } from '@portfolio/layout-core/plan';
import type { IndexedWallMesh } from '$lib/layout/wall-mesh-types';
import {
	acquireFinishViews,
	type FinishViewGeneration,
	type FinishViewIssue,
	type FinishViewLease,
} from '$lib/render/resources/finish-views';
import {
	beginFinishOutcomeRequest,
	classifyFinishViewIssues,
	type FinishOutcomeSink,
	type FinishTargetOutcomeState,
} from '$lib/render/resources/finish-outcome-sink';
import type { Texture } from 'three';

type VariantLease = {
	readonly seed: string;
	readonly rx: number;
	readonly ry: number;
	readonly rotation: number;
	readonly offset: readonly [number, number];
	readonly scope: TextureLoadScope | null;
	readonly maps: MaterialTextureMaps;
};
type SurfaceLook = SceneSurfaceLook & {
	loaded: boolean;
	views: FinishViewLease | null;
	controller: AbortController | null;
	/** Every store lease taken from this look, so an emission write reaches them. */
	readonly leases: Set<ReturnType<MaterialStore['acquire']>>;
	readonly targets: Set<string>;
	lastOutcome: {
		readonly state: FinishTargetOutcomeState;
		readonly issues: readonly FinishViewIssue[];
		readonly sampledPins: readonly string[];
		readonly requestGeneration: number;
	} | null;
};

/**
 * The one descriptor-backed Wall material factory used by Stage and visitor.
 * A tagged face resolves its Scene-owned Finish through the shared material
 * resolver; an untagged cap/reveal keeps the Layout default. Wall UVs are in
 * metres, so the resolver is asked for one square metre and its mapping scale
 * becomes repeats-per-metre rather than a second surface-size multiplier.
 */
export function createVisitorWallMaterialFactory(
	store: MaterialStore,
	resolveTint: (roomId: string) => string,
	emissiveIntensity = 0,
	treatment: MaterialTreatment | undefined = undefined,
	options: {
		readonly cutaway?: true;
		readonly scope?: TextureLoadScope | null;
		readonly resolveSurfaceLook?: SceneSurfaceLookResolver;
		readonly reflectionFor?: SurfaceReflection;
		readonly onMaterialChange?: () => void;
		/** The owning Canvas's generation; a replacement refuses only its own loads. */
		readonly viewGeneration?: () => FinishViewGeneration | null;
		/** Optional Stage-only sink for sampled Finish view outcomes. */
		readonly onFinishOutcome?: FinishOutcomeSink;
	} = {},
): {
	factory: WallMeshMaterialFactory;
	reloadTextures: () => void;
	dispose: () => void;
} {
	const defaultDefinition = getMaterial('plaster-warm');
	const scope = options.scope ?? null;
	const leases = new Map<string, ReturnType<MaterialStore['acquire']>>();
	const variants = new Map<string, VariantLease>();
	const looks = new Map<string, SurfaceLook>();
	let disposed = false;

	function assignedLook(mesh: IndexedWallMesh, side: LayoutWallSide): SceneSurfaceLook | null {
		const wallId = mesh.wallRanges[0]?.segmentId;
		return wallId === undefined || options.resolveSurfaceLook === undefined
			? null
			: options.resolveSurfaceLook({ kind: 'wall-side', wallId, side });
	}

	function defaultLook(mesh: IndexedWallMesh): SurfaceLook {
		const treated = applyTreatment(treatment, {
			color: resolveTint(mesh.roomId),
			roughness: defaultDefinition.roughness,
			metalness: defaultDefinition.metalness,
			slotUris: {},
			normalScale: null,
		});
		return {
			material: {
				kind: 'standard',
				color: treated.color,
				roughness: treated.roughness,
				metalness: treated.metalness,
				emissive: treated.color,
				emissiveIntensity,
				toneMapped: emissiveIntensity === 0,
				...(options.cutaway === true ? { cutaway: true as const } : {}),
			},
			textures: null,
			loaded: true,
			views: null,
			controller: null,
			leases: new Set(),
			targets: new Set(),
			lastOutcome: null,
		};
	}

	function sceneLook(mesh: IndexedWallMesh, side: LayoutWallSide): SurfaceLook {
		const look = assignedLook(mesh, side);
		if (look === null) return defaultLook(mesh);
		const material: StandardMaterialDescriptor = {
			...look.material,
			...(options.cutaway === true ? { cutaway: true } : {}),
		};
		const sampled = material.kind === 'standard' && material.finish !== undefined;
		return {
			material,
			textures: look.textures,
			...(look.finishKey === undefined ? {} : { finishKey: look.finishKey }),
			loaded: sampled ? false : look.textures === null,
			views: null,
			controller: null,
			leases: new Set(),
			targets: new Set(),
			lastOutcome: null,
		};
	}

	/**
	 * A look's cache identity is its material identity, not a serialization of
	 * every value. The Glow emission is deliberately outside `materialKey`, so an
	 * emission-only edit finds the same retained look and writes uniforms instead
	 * of taking another lease or rebuilding a Wall.
	 */
	function keyForLook(look: SurfaceLook): string {
		return `${materialKey(look.material)}|${JSON.stringify(look.textures)}|${look.finishKey ?? ''}`;
	}

	/** Apply a changed emission to every lease the retained look already holds. */
	function syncEmission(look: SurfaceLook, next: StandardMaterialDescriptor): boolean {
		if (!emissionChanged(look.material, next)) return false;
		look.material = next;
		for (const lease of look.leases) {
			applyLinkedEmission(lease.material as unknown as EmissiveMaterial, next);
		}
		return true;
	}

	function emitOutcome(
		look: SurfaceLook,
		state: FinishTargetOutcomeState,
		issues: readonly FinishViewIssue[],
		sampledPins: readonly string[],
		requestGeneration: number,
	): void {
		look.lastOutcome = { state, issues, sampledPins, requestGeneration };
		if (options.onFinishOutcome === undefined || look.finishKey === undefined) return;
		for (const targetKey of look.targets) {
			options.onFinishOutcome({
				targetKey,
				finishKey: look.finishKey,
				state,
				issues,
				sampledPins,
				requestGeneration,
			});
		}
	}

	function ensureLook(mesh: IndexedWallMesh, side: LayoutWallSide): SurfaceLook {
		const candidate = sceneLook(mesh, side);
		const key = keyForLook(candidate);
		const wallId = mesh.wallRanges[0]?.segmentId;
		const targetKey =
			wallId === undefined ? null : `surface:${surfaceKey({ kind: 'wall-side', wallId, side })}`;
		const existing = looks.get(key);
		if (existing !== undefined) {
			syncEmission(existing, candidate.material);
			if (targetKey !== null && !existing.targets.has(targetKey)) {
				existing.targets.add(targetKey);
				if (existing.lastOutcome !== null && existing.finishKey !== undefined) {
					options.onFinishOutcome?.({
						targetKey,
						finishKey: existing.finishKey,
						state: existing.lastOutcome.state,
						issues: existing.lastOutcome.issues,
						sampledPins: existing.lastOutcome.sampledPins,
						requestGeneration: existing.lastOutcome.requestGeneration,
					});
				}
			}
			return existing;
		}
		if (targetKey !== null) candidate.targets.add(targetKey);
		looks.set(key, candidate);
		loadLook(candidate);
		return candidate;
	}

	function loadLook(candidate: SurfaceLook): void {
		const sampled =
			candidate.material.kind === 'standard' && candidate.material.finish !== undefined;
		if (sampled) {
			const sources = candidate.textures?.views ?? [];
			const sampledPins = [
				...new Set(sources.flatMap((source) => (source.pin === undefined ? [] : [source.pin]))),
			];
			const controller = new AbortController();
			candidate.controller = controller;
			const requestGeneration = beginFinishOutcomeRequest();
			emitOutcome(candidate, 'pending', [], sampledPins, requestGeneration);
			void acquireFinishViews(
				sources,
				scope,
				controller.signal,
				options.viewGeneration?.() ?? undefined,
			)
				.then((lease) => {
					if (candidate.controller === controller) candidate.controller = null;
					if (disposed || controller.signal.aborted) {
						lease.release();
						return;
					}
					const named = new Set((candidate.textures?.views ?? []).map((source) => source.view));
					const complete =
						lease.issues.length === 0 && Object.keys(lease.views).length === named.size;
					emitOutcome(
						candidate,
						classifyFinishViewIssues(lease.issues, complete),
						lease.issues,
						sampledPins,
						requestGeneration,
					);
					if (!complete) {
						lease.release();
						return;
					}
					candidate.views = lease;
					candidate.loaded = true;
					options.onMaterialChange?.();
				})
				.catch(() => undefined);
		} else {
			if (candidate.finishKey !== undefined) {
				// No sampled image remains: a previous runtime incident is obsolete.
				emitOutcome(candidate, 'ready', [], [], beginFinishOutcomeRequest());
			}
			if (candidate.textures !== null) {
				void loadEffectiveTextures(candidate.textures, scope).then((result) => {
					if (disposed || result.status === 'failed' || result.status === 'fallback') return;
					candidate.loaded = true;
					options.onMaterialChange?.();
				});
			}
		}
	}

	function descriptorFor(look: SurfaceLook): {
		descriptor: StandardMaterialDescriptor;
		maps?: MaterialTextureMaps;
		views?: Readonly<Record<string, Texture>>;
	} {
		const sampled = look.material.kind === 'standard' && look.material.finish !== undefined;
		if (sampled) {
			if (!look.loaded || look.views === null) {
				const { finish: _finish, ...plain } = look.material;
				return { descriptor: plain as StandardMaterialDescriptor };
			}
			return { descriptor: look.material, views: look.views.views };
		}
		const texture = look.textures;
		if (texture === null || !look.loaded) return { descriptor: look.material };
		const variantKey = effectiveTextureVariantKey(
			texture.variantSeed,
			texture.repeat[0],
			texture.repeat[1],
			texture.rotation,
			scope,
			texture.offset,
		);
		let variant = variants.get(variantKey);
		if (variant === undefined) {
			const maps = acquireEffectiveVariant(
				texture,
				texture.repeat[0],
				texture.repeat[1],
				texture.rotation,
				scope,
				texture.offset,
			) as MaterialTextureMaps;
			variant = {
				seed: texture.variantSeed,
				rx: texture.repeat[0],
				ry: texture.repeat[1],
				rotation: texture.rotation,
				offset: texture.offset,
				scope,
				maps,
			};
			variants.set(variantKey, variant);
		}
		const textures: Partial<Record<MaterialTextureSlotKey, string>> = {};
		for (const slot of Object.keys(variant.maps) as MaterialTextureSlotKey[])
			textures[slot] = variantKey;
		return Object.keys(textures).length === 0
			? { descriptor: look.material }
			: { descriptor: { ...look.material, textures }, maps: variant.maps };
	}

	function leaseFor(
		look: SurfaceLook,
		binding?: ReflectionBinding | null,
	): ReturnType<MaterialStore['acquire']> {
		const resolved = descriptorFor(look);
		// The emission value is not identity: equal materials share one lease and
		// an emission-only edit also shares it, applying the new value as a uniform.
		const leaseKey = `${materialKey(resolved.descriptor)}|${look.views?.key ?? ''}|${binding?.id ?? ''}`;
		let lease = leases.get(leaseKey);
		if (lease === undefined) {
			lease = store.acquire(resolved.descriptor, resolved.maps, undefined, resolved.views, binding);
			leases.set(leaseKey, lease);
		}
		look.leases.add(lease);
		return lease;
	}

	const factory: WallMeshMaterialFactory = (_surfaceKey, mesh, paintSide) => {
		const look = paintSide === undefined ? defaultLook(mesh) : ensureLook(mesh, paintSide);
		let binding: ReflectionBinding | null | undefined;
		if (paintSide !== undefined && options.reflectionFor) {
			const wallId = mesh.wallRanges[0]?.segmentId;
			if (wallId !== undefined) {
				binding = options.reflectionFor({ kind: 'wall-side', wallId, side: paintSide });
			}
		}
		const lease = leaseFor(look, binding);
		return { material: lease.material };
	};

	return {
		factory,
		reloadTextures: () => {
			if (disposed) return;
			// An unfinished Finish acquisition follows a Retry by itself.
			for (const look of looks.values()) {
				if (!look.loaded && look.controller === null) loadLook(look);
			}
		},
		dispose: () => {
			if (disposed) return;
			disposed = true;
			for (const lease of leases.values()) lease.release();
			for (const variant of variants.values()) {
				releaseEffectiveVariant(
					variant.seed,
					variant.rx,
					variant.ry,
					variant.rotation,
					variant.scope,
					variant.offset,
				);
			}
			for (const look of looks.values()) {
				look.controller?.abort();
				look.views?.release();
			}
			leases.clear();
			variants.clear();
			looks.clear();
		},
	};
}
