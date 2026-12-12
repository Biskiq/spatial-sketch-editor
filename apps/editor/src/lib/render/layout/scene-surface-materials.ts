import type { SurfaceReflection } from '../reflection-bindings';
import type { MaterialStore, MaterialTextureMaps } from '$lib/render/resources/material-store';
import type { TextureLoadScope } from '$lib/render/resources/texture-store';
import {
	acquireEffectiveVariant,
	effectiveTextureVariantKey,
	loadEffectiveTextures,
	releaseEffectiveVariant,
} from '$lib/render/resources/texture-store';
import {
	type MaterialTextureSlotKey,
	type StandardMaterialDescriptor,
} from '$lib/render/resources/material-descriptor';
import { materialKey } from '$lib/render/resources/material-key';
import {
	applyLinkedEmission,
	emissionChanged,
	type EmissiveMaterial,
} from '$lib/render/resources/finish-sampling';
import { surfaceKey } from '@portfolio/layout-core/plan';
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
import type { Material } from 'three';
import type { SceneSurfaceLook, SceneSurfaceLookResolver, SceneSurfaceRef } from './surface-look';

type SurfaceLook = SceneSurfaceLook & {
	readonly key: string;
	loaded: boolean;
	views: FinishViewLease | null;
	controller: AbortController | null;
	retryTimer: ReturnType<typeof setTimeout> | null;
	attempt: number;
	/**
	 * Transient acquisition failures already retried. A Canvas replacement can
	 * refuse the first token before the new generation is visible; one bounded
	 * re-acquire turns that into a rendered Finish instead of a permanent solid
	 * fallback. Typed image failures and a tight budget are never retried here.
	 */
	transientRetries: number;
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
type Variant = {
	readonly seed: string;
	readonly rx: number;
	readonly ry: number;
	readonly rotation: number;
	readonly offset: readonly [number, number];
	readonly scope: TextureLoadScope | null;
	readonly maps: MaterialTextureMaps;
};

/** Lease Scene-resolved floor/lid looks through the Canvas material store. */
export function createSceneSurfaceMaterials(input: {
	readonly store: MaterialStore;
	readonly scope: TextureLoadScope | null;
	readonly onMaterialChange: () => void;
	readonly resolveSurfaceLook?: SceneSurfaceLookResolver;
	readonly reflectionFor?: SurfaceReflection;
	/** The owning Canvas's generation; a replacement refuses only its own loads. */
	readonly viewGeneration?: () => FinishViewGeneration | null;
	/** Optional Stage-only sink for sampled Finish view outcomes. */
	readonly onFinishOutcome?: FinishOutcomeSink;
}): {
	materialFor(surface: SceneSurfaceRef): Material | null;
	materialKeys(): readonly string[];
	/** Start a full refresh: only looks asked for after this are retained. */
	beginRefresh(): void;
	/** Release looks no retained surface asked for during the last full refresh. */
	reconcile(): void;
	reloadTextures(): void;
	dispose(): void;
} {
	const leases = new Map<string, ReturnType<MaterialStore['acquire']>>();
	const variants = new Map<string, Variant>();
	const looks = new Map<string, SurfaceLook>();
	/** Looks asked for since the last reconcile; a full refresh fills this set. */
	const touched = new Set<SurfaceLook>();
	let disposed = false;

	function emitOutcome(
		look: SurfaceLook,
		state: FinishTargetOutcomeState,
		issues: readonly FinishViewIssue[],
		sampledPins: readonly string[],
		requestGeneration: number,
	): void {
		look.lastOutcome = { state, issues, sampledPins, requestGeneration };
		if (input.onFinishOutcome === undefined || look.finishKey === undefined) return;
		for (const targetKey of look.targets) {
			input.onFinishOutcome({
				targetKey,
				finishKey: look.finishKey,
				state,
				issues,
				sampledPins,
				requestGeneration,
			});
		}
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

	function lookFor(surface: SceneSurfaceRef): SurfaceLook | null {
		const resolved = input.resolveSurfaceLook?.(surface) ?? null;
		if (resolved === null) return null;
		// Identity, not a value serialization: the Glow emission is outside
		// `materialKey`, so an emission-only edit retains this look and its leases.
		const key = `${materialKey(resolved.material)}|${JSON.stringify(resolved.textures)}|${resolved.finishKey ?? ''}`;
		const targetKey = `surface:${surfaceKey(surface)}`;
		const existing = looks.get(key);
		if (existing !== undefined) {
			touched.add(existing);
			syncEmission(existing, resolved.material);
			if (!existing.targets.has(targetKey)) {
				existing.targets.add(targetKey);
				if (existing.lastOutcome !== null && existing.finishKey !== undefined) {
					input.onFinishOutcome?.({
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
		const sampled = resolved.material.kind === 'standard' && resolved.material.finish !== undefined;
		const look: SurfaceLook = {
			...resolved,
			key,
			loaded: sampled ? false : resolved.textures === null,
			views: null,
			controller: null,
			retryTimer: null,
			attempt: 0,
			transientRetries: 0,
			leases: new Set(),
			targets: new Set([targetKey]),
			lastOutcome: null,
		};
		looks.set(key, look);
		touched.add(look);
		loadLook(look);
		return look;
	}

	function clearRetry(look: SurfaceLook): void {
		if (look.retryTimer === null) return;
		clearTimeout(look.retryTimer);
		look.retryTimer = null;
	}

	function cancelLook(look: SurfaceLook): void {
		clearRetry(look);
		look.controller?.abort();
		look.controller = null;
		look.attempt += 1;
	}

	function loadLook(look: SurfaceLook): void {
		if (look.material.kind === 'standard' && look.material.finish !== undefined) {
			clearRetry(look);
			if (look.loaded) return;
			const attempt = ++look.attempt;
			const sources = look.textures?.views ?? [];
			const sampledPins = [
				...new Set(sources.flatMap((source) => (source.pin === undefined ? [] : [source.pin]))),
			];
			const controller = new AbortController();
			look.controller = controller;
			const requestGeneration = beginFinishOutcomeRequest();
			const retryTransient = () => {
				if (
					disposed ||
					controller.signal.aborted ||
					looks.get(look.key) !== look ||
					look.attempt !== attempt ||
					look.loaded ||
					look.controller !== null ||
					look.retryTimer !== null ||
					look.transientRetries >= 2
				)
					return;
				look.transientRetries += 1;
				look.retryTimer = setTimeout(() => {
					look.retryTimer = null;
					if (
						disposed ||
						controller.signal.aborted ||
						looks.get(look.key) !== look ||
						look.attempt !== attempt ||
						look.loaded ||
						look.controller !== null
					)
						return;
					loadLook(look);
				}, 60 * look.transientRetries);
			};
			emitOutcome(look, 'pending', [], sampledPins, requestGeneration);
			void acquireFinishViews(
				sources,
				input.scope,
				controller.signal,
				input.viewGeneration?.() ?? undefined,
			).then(
				(lease) => {
					if (look.controller === controller) look.controller = null;
					if (
						disposed ||
						controller.signal.aborted ||
						looks.get(look.key) !== look ||
						look.attempt !== attempt
					) {
						lease.release();
						return;
					}
					const named = new Set(sources.map((source) => source.view));
					const complete =
						lease.issues.length === 0 && Object.keys(lease.views).length === named.size;
					const state = classifyFinishViewIssues(lease.issues, complete);
					emitOutcome(look, state, lease.issues, sampledPins, requestGeneration);
					if (!complete) {
						lease.release();
						// A replaced Canvas refuses the token it issued under the old
						// generation. Re-ask once the new generation is current: otherwise
						// this look would keep drawing the solid fallback forever even
						// though its images are available. A typed load failure or budget
						// refusal needs the creator/working set, not another attempt.
						if (state === 'pending') retryTransient();
						return;
					}
					look.transientRetries = 0;
					const previous = look.views;
					look.views = lease;
					look.loaded = true;
					previous?.release();
					input.onMaterialChange();
				},
				() => {
					// An unexpected rejection must not strand this look behind a
					// controller that never clears; re-ask within the same bound.
					if (look.controller === controller) look.controller = null;
					retryTransient();
				},
			);
		} else {
			if (look.finishKey !== undefined) {
				// No sampled image remains: the Finish is healthy and an older
				// runtime incident must not outlive it.
				emitOutcome(look, 'ready', [], [], beginFinishOutcomeRequest());
			}
			if (look.textures !== null) {
				void loadEffectiveTextures(look.textures, input.scope).then((result) => {
					if (disposed || result.status === 'failed' || result.status === 'fallback') return;
					look.loaded = true;
					input.onMaterialChange();
				});
			}
		}
	}

	function descriptorFor(look: SurfaceLook): {
		descriptor: typeof look.material;
		maps?: MaterialTextureMaps;
		views?: Readonly<Record<string, import('three').Texture>>;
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
		const key = effectiveTextureVariantKey(
			texture.variantSeed,
			texture.repeat[0],
			texture.repeat[1],
			texture.rotation,
			input.scope,
			texture.offset,
		);
		let variant = variants.get(key);
		if (variant === undefined) {
			const maps = acquireEffectiveVariant(
				texture,
				texture.repeat[0],
				texture.repeat[1],
				texture.rotation,
				input.scope,
				texture.offset,
			) as MaterialTextureMaps;
			variant = {
				seed: texture.variantSeed,
				rx: texture.repeat[0],
				ry: texture.repeat[1],
				rotation: texture.rotation,
				offset: texture.offset,
				scope: input.scope,
				maps,
			};
			variants.set(key, variant);
		}
		const textures: Partial<Record<MaterialTextureSlotKey, string>> = {};
		for (const slot of Object.keys(variant.maps) as MaterialTextureSlotKey[]) textures[slot] = key;
		return Object.keys(textures).length === 0
			? { descriptor: look.material }
			: { descriptor: { ...look.material, textures }, maps: variant.maps };
	}

	return {
		materialFor(surface) {
			const look = lookFor(surface);
			if (look === null) return null;
			const resolved = descriptorFor(look);
			// The producer admits the receiver; this factory only asks for its binding.
			const binding =
				resolved.descriptor.kind === 'standard' ? input.reflectionFor?.(surface) : null;
			const key = `${materialKey(resolved.descriptor)}|${look.views?.key ?? ''}|${binding?.id ?? ''}`;
			let lease = leases.get(key);
			if (lease === undefined) {
				lease = input.store.acquire(
					resolved.descriptor,
					resolved.maps,
					undefined,
					resolved.views,
					binding,
				);
				leases.set(key, lease);
			}
			look.leases.add(lease);
			return lease.material;
		},
		materialKeys() {
			return [...leases.values()].map((lease) => lease.key);
		},
		beginRefresh() {
			if (disposed) return;
			touched.clear();
		},
		reconcile() {
			if (disposed) return;
			for (const [key, look] of looks) {
				if (touched.has(look)) continue;
				cancelLook(look);
				look.views?.release();
				for (const lease of look.leases) {
					for (const [leaseKey, held] of leases) {
						if (held !== lease) continue;
						lease.release();
						leases.delete(leaseKey);
					}
				}
				looks.delete(key);
			}
			touched.clear();
		},
		reloadTextures() {
			if (disposed) return;
			// An unfinished Finish acquisition follows a Retry by itself.
			for (const look of looks.values()) {
				if (!look.loaded && look.controller === null) {
					clearRetry(look);
					look.transientRetries = 0;
					loadLook(look);
				}
			}
		},
		dispose() {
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
				cancelLook(look);
				look.views?.release();
			}
			leases.clear();
			variants.clear();
			looks.clear();
		},
	};
}
