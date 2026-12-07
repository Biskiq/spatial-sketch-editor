import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ReflectionBinding } from './resources/reflection-store';
import type { EntityReflection } from './reflection-bindings';
import { modelReflection } from './scene-item-bounds';
/**
 * Retain model roots, fallback geometry and approved templates by their own
 * identity. Arrival tokens stop superseded work from mounting; the material
 * store owns every realized surface.
 */
import { Group, type Box3, type Object3D } from 'three';
import { countWork } from '@portfolio/layout-core/kernel';
import type { CasterChannel } from './resources/caster-channel';
import type { GeometryLease, GeometryStore } from './resources/geometry-store';
import type { MaterialLease, MaterialStore } from './resources/material-store';
import type { SceneModelGlow, SceneModelItem, SceneModelLook } from './resources/scene-render-item';
import { loadEffectiveTextures, type TextureLoadScope } from './resources/texture-store';
import {
	applyGlowEdit,
	buildFallbackEntry,
	glowRealization,
	glowValueOf,
	placeEntry,
	releaseFallbackEntry,
	sourceOfEntry,
	stateWithGlowIssue,
} from './scene-model-runtime';
import {
	acquireFinishViews,
	type FinishViewGeneration,
	type FinishViewLease,
} from './resources/finish-views';
import {
	beginFinishOutcomeRequest,
	classifyFinishViewIssues,
	type FinishOutcomeSink,
} from './resources/finish-outcome-sink';
import {
	createArrivalGate,
	modelLookFor,
	nextModelEntityId,
	texturesReady,
	type ArrivalGate,
} from './models/model-presentation';
import type {
	ModelRealization,
	ModelRealizationOptions,
	ModelStyle,
} from './models/model-realization';
import type { ModelPartResolution } from './models/model-parts';

/**
 * A drawn instance's inspection. Structurally the asset catalogue's `AssetMetrics`,
 * declared here because the catalogue types reach authored Scene truth, which no
 * representation may import.
 */
export type SceneModelMetrics = {
	dimensions: [number, number, number];
	meshCount: number;
	materialCount: number;
	triangleCount: number;
	animationNames: string[];
};

/** A parsed model: the template every instance clones, its animation names and its parts. */
export type ModelTemplate = {
	readonly template: Object3D;
	readonly animationNames: readonly string[];
	/**
	 * The pinned primitive roles resolved at load. Absent means an unqualified
	 * template: the pre-P6 whole-model behaviour, with no role split.
	 */
	readonly parts?: ModelPartResolution;
};

/** One instance's claim on a URL's template. `release` is idempotent. */
export type ModelTemplateLease = {
	readonly ready: Promise<ModelTemplate>;
	release(): void;
};

export type ModelLoaderStats = {
	/** Distinct URL requests made, monotone. */
	readonly requested: number;
	/** Requests that failed, monotone. */
	readonly failed: number;
	/** Templates cached now. */
	readonly templates: number;
	/** Template leases held now. */
	readonly leases: number;
};

/** The per-Canvas template cache. */
export type ModelTemplateLoader = {
	/** `assetId` authorises the pinned part inventory; the URL alone cannot. */
	acquire(url: string, assetId: string): ModelTemplateLease;
	stats(): ModelLoaderStats;
	dispose(): void;
};

/**
 * The lazily loaded model support (`models/scene-model-support`), injected. A
 * structural type, so this handler imports neither the loader nor SkeletonUtils.
 */
export type SceneModelSupport = {
	createLoader(): ModelTemplateLoader;
	realize(template: Object3D, options: ModelRealizationOptions): ModelRealization;
	inspect(
		root: Object3D,
		animationNames: readonly string[],
	): { bounds: Box3; metrics: SceneModelMetrics };
};

export type SceneModelStatus = 'loading' | 'ready' | 'failed' | 'fallback';

/** What one model shows now: the asset QA page and tests read this. */
export type SceneModelState = {
	readonly status: SceneModelStatus;
	readonly error?: string;
	/** The admission state of the arrived template's pinned primitive roles. */
	readonly parts?: ModelPartResolution['kind'];
	/** Why a pinned inventory was unavailable for the arrived bytes. */
	readonly partsReason?: string;
	/** The drawn instance's inspection, in the asset's own frame. */
	readonly metrics?: SceneModelMetrics;
	readonly bounds?: Box3;
	/** Animation names of the drawn template. Playback is not a product feature. */
	readonly animationNames?: readonly string[];
	/** The linked Glow's receiver roles did not realize; nothing was emitted. */
	readonly glowIssue?: string;
};

/** Runtime inputs that are not Scene truth, read on every update. */
export type SceneModelContext = {
	readonly reflectionLayout?: CompiledLayoutGeometry;
	readonly reflectionAt?: EntityReflection;
	readonly support: SceneModelSupport | null;
	/** Resolved approved creator-model bytes: model id → derivative URL. */
	readonly urls: ReadonlyMap<string, string> | null;
	/** The texture cache namespace a remap loads under. */
	readonly scope: TextureLoadScope | null;
};

export type SceneModelStats = {
	readonly items: number;
	/** New entities: root, fallback and (when loadable) a load. */
	readonly built: number;
	/** Entities this update did not touch. */
	readonly kept: number;
	/** Groups moved (or shown/hidden) without any rebuild. */
	readonly moved: number;
	/** Existing entities whose bytes changed: instance released, new load started. */
	readonly replaced: number;
	/** Fallback bodies rebuilt for a changed fallback. */
	readonly refallbacked: number;
	/** Presentations started for a changed look, wireframe, shadow flag or scope. */
	readonly restyled: number;
	/** Loads started this update, including ones waiting for the support to arrive. */
	readonly loads: number;
	readonly released: number;
};

export type SceneModelRepresentationOptions = {
	readonly store: MaterialStore;
	readonly geometry: GeometryStore;
	readonly casters: CasterChannel;
	/** Register an entity root with the host's pick index; returns the unregister. */
	readonly onRoot?: (id: string, root: Object3D) => (() => void) | void;
	/** A drawn instance mounted or restyled: the frame changed imperatively. */
	readonly onDrawn?: (id: string) => void;
	/** A model's load status changed. */
	readonly onState?: (id: string, state: SceneModelState) => void;
	/** The owning Canvas's generation; a replacement refuses only its own loads. */
	readonly viewGeneration?: () => FinishViewGeneration | null;
	/** Optional Stage-only sink for sampled Finish view outcomes. */
	readonly onFinishOutcome?: FinishOutcomeSink;
	/**
	 * A linked Glow whose exact receiver primitive could not be realized. One
	 * diagnostic per affected fixture; no emission is delivered.
	 */
	readonly onGlowIssue?: (id: string, reason: string) => void;
};

export type SceneModelRepresentation = {
	readonly object3d: Group;
	update(items: readonly SceneModelItem[], context: SceneModelContext): SceneModelStats;
	/** Re-evaluate accepted Room membership without rebuilding loaded instances. */
	refreshReflection(context: SceneModelContext): number;
	objectOf(id: string): Object3D | null;
	stateOf(id: string): SceneModelState | null;
	/** The per-Canvas loader's counts, or null before the support arrived. */
	loaderStats(): ModelLoaderStats | null;
	/** Ask again for the images that failed, as Scene items do. */
	reloadTextures(): void;
	/** Resolves when no load or texture completion is still pending. Observation only. */
	idle(): Promise<void>;
	dispose(): void;
};

type Fallback = {
	readonly key: string;
	readonly group: Group;
	readonly geometries: GeometryLease[];
	readonly materials: MaterialLease[];
};

/** An arrived template, as the load that produced it named it. Plain data. */
type Arrival = {
	readonly token: number;
	readonly url: string;
	readonly support: SceneModelSupport;
	readonly template: Object3D;
	readonly animationNames: readonly string[];
	readonly parts: ModelPartResolution;
};

/** The style one presentation applies, captured when the presentation starts. */
type Presentation = {
	readonly reflection?: ReflectionBinding | null;
	readonly key: string;
	readonly look: SceneModelLook | null;
	readonly glow?: SceneModelGlow;
	readonly treatment?: 'flat-colour' | 'clay';
	readonly scope: TextureLoadScope | null;
	readonly wireframe: boolean;
	readonly castShadow: boolean;
	readonly receiveShadow: boolean;
	/** The sampled views acquired for this presentation, if it has a Finish. */
	readonly views?: FinishViewLease | null;
};

type Entry = {
	reflection?: ReflectionBinding | null;
	/** The measured template bounds, once those bytes arrived. */
	loadedBounds: Box3 | null;
	/** The latest accepted context, for a loaded-bounds re-admission. */
	context: SceneModelContext;
	readonly id: string;
	/** This entity's caster name on the channel. */
	readonly caster: string;
	readonly root: Group;
	readonly placement: Group;
	readonly presentation: Group;
	readonly gate: ArrivalGate;
	item: SceneModelItem;
	/** The bytes this entity draws: the item's source and the resolved URL. */
	source: string;
	url: string | null;
	/** The style the entity should show: the item's style and the scope. */
	style: string;
	scope: TextureLoadScope | null;
	fallback: Fallback | null;
	lease: ModelTemplateLease | null;
	arrival: Arrival | null;
	realization: ModelRealization | null;
	/** The sampled view lease the drawn instance currently holds. */
	views: FinishViewLease | null;
	/** Cancels the current Finish-view acquisition on restyle/release. */
	controller: AbortController | null;
	/** Bumped by every presentation, arrival and release: only the newest may apply. */
	generation: number;
	/** The style and view textures the drawn instance shows now. */
	shown: string | null;
	/** The linear emission last applied to this instance, as canonical text. */
	glowValue: string;
	/** The linked receiver role realization failed for this fixture. */
	glowIssue: string | undefined;
	/** The current presentation's images arrived. */
	textured: boolean;
	state: SceneModelState;
	unregister: (() => void) | null;
};

function drawnFlags(item: SceneModelItem): string {
	return `${item.visible}|${item.castShadow}|${item.receiveShadow}`;
}

function styleOf(
	item: SceneModelItem,
	context: SceneModelContext,
	reflection?: ReflectionBinding | null,
): string {
	return `${item.styleKey}|${context.scope?.scopeId ?? '-'}|${reflection?.id ?? '-'}`;
}

export function createSceneModelRepresentation(
	options: SceneModelRepresentationOptions,
): SceneModelRepresentation {
	const object3d = new Group();
	object3d.name = 'SceneModels';
	const entries = new Map<string, Entry>();
	const pending = new Set<Promise<void>>();
	let loader: ModelTemplateLoader | null = null;
	let disposed = false;
	let previous: { items: readonly SceneModelItem[]; context: SceneModelContext } | null = null;

	function track(job: Promise<void>): void {
		pending.add(job);
		const settle = (): void => {
			pending.delete(job);
		};
		void job.then(settle, settle);
	}

	function setState(entry: Entry, state: SceneModelState): void {
		const next = stateWithGlowIssue(state, entry.glowIssue);
		entry.state = next;
		options.onState?.(entry.id, next);
	}

	/** The fallback shows while no instance is drawn, and always matches the item. */
	function syncFallback(entry: Entry): boolean {
		if (entry.realization !== null) return false;
		if (entry.fallback !== null && entry.fallback.key === entry.item.fallbackKey) return false;
		releaseFallbackEntry(entry);
		buildFallbackEntry(entry, options.geometry, (material) => options.store.acquire(material));
		return true;
	}

	/**
	 * Give back the drawn instance and its template lease, and reject every load and
	 * texture completion still in flight for this entity.
	 */
	function releaseSource(entry: Entry): void {
		entry.gate.close();
		entry.arrival = null;
		entry.loadedBounds = null;
		entry.generation += 1;
		entry.controller?.abort();
		entry.controller = null;
		entry.lease?.release();
		entry.lease = null;
		if (entry.realization !== null) {
			options.casters.publish({ kind: 'released', entity: entry.caster });
			entry.realization.root.removeFromParent();
			entry.realization.release();
			entry.realization = null;
		}
		// The views go back after the realization that samples them.
		entry.views?.release();
		entry.views = null;
		entry.shown = null;
		entry.textured = false;
	}

	/**
	 * Show a presentation on the arrived template. The first show mounts the instance
	 * and retires the fallback; later shows restyle it. A gate-closed arrival never shows.
	 */
	function show(
		entry: Entry,
		current: Arrival,
		look: Presentation,
		textured: boolean,
		views: FinishViewLease | null = null,
	): void {
		if (!entry.gate.accepts(current.token)) {
			views?.release();
			return;
		}
		// The loaded template's own measured extent is the drawn extent. Recompute
		// admission here, after the bytes exist and before the instance is built,
		// so a model that leaves the Room cannot keep a local binding by its
		// authored envelope alone.
		const inspection = current.support.inspect(current.template, current.animationNames);
		entry.loadedBounds = inspection.bounds;
		const reflection = modelReflection(entry.context, entry.item, inspection.bounds);
		entry.reflection = reflection;
		const style: ModelStyle = {
			reflection,
			look:
				look.look === null
					? null
					: modelLookFor(look.look, look.scope, textured, look.look.finish, views?.views),
			...(look.glow === undefined ? {} : { glow: look.glow }),
			...(look.treatment === undefined ? {} : { treatment: look.treatment }),
			wireframe: look.wireframe,
			castShadow: look.castShadow,
			receiveShadow: look.receiveShadow,
		};
		entry.textured = textured;
		// View ids survive a Retry or a new pin; the textures under them do not.
		const bytes = Object.values(views?.views ?? {}).map((texture) => texture.uuid);
		const key = `${look.key}|${reflection?.id ?? '-'}|${textured}|${views?.key ?? ''}|${bytes}`;
		if (entry.realization === null) {
			const next = current.support.realize(current.template, {
				asset: current.url,
				assetId: entry.item.assetId,
				...glowRealization(
					entry.item,
					(reason) => {
						// One diagnostic per affected fixture, not one per restyle.
						if (entry.glowIssue === reason) return;
						entry.glowIssue = reason;
						options.onGlowIssue?.(entry.id, reason);
					},
					() => {
						entry.glowIssue = undefined;
					},
				),
				store: options.store,
				parts: current.parts,
				...style,
			});
			entry.realization = next;
			entry.views?.release();
			entry.views = views;
			entry.shown = key;
			entry.glowValue = glowValueOf(entry.item);
			releaseFallbackEntry(entry);
			entry.presentation.add(next.root);
			setState(entry, {
				status: 'ready',
				metrics: inspection.metrics,
				bounds: inspection.bounds,
				animationNames: current.animationNames,
				parts: current.parts.kind,
				...(current.parts.kind === 'unavailable' ? { partsReason: current.parts.reason } : {}),
			});
			options.casters.publish({ kind: 'arrived', entity: entry.caster });
			options.onDrawn?.(entry.id);
			return;
		}
		if (entry.shown === key) {
			if (views !== entry.views) views?.release();
			return;
		}
		entry.realization.restyle(style);
		entry.views?.release();
		entry.views = views;
		entry.shown = key;
		entry.glowValue = glowValueOf(entry.item);
		options.onDrawn?.(entry.id);
	}

	/** Present the current style under a distinct arrival generation. */
	function present(entry: Entry): void {
		const current = entry.arrival;
		if (current === null || !entry.gate.accepts(current.token)) return;
		const look: Presentation = {
			key: entry.style,
			reflection: entry.reflection,
			look: entry.item.look,
			...(entry.item.glow === undefined ? {} : { glow: entry.item.glow }),
			...(entry.item.treatment === undefined ? {} : { treatment: entry.item.treatment }),
			scope: entry.scope,
			wireframe: entry.item.wireframe,
			castShadow: entry.item.castShadow,
			receiveShadow: entry.item.receiveShadow,
		};
		entry.generation += 1;
		entry.textured = false;
		const id = entry.generation;
		const active = look.look;
		if (active === null) {
			show(entry, current, look, false);
			return;
		}
		if (active.finish !== undefined) {
			// A sampled Finish loads only the views named by its plan.
			entry.controller?.abort();
			const controller = new AbortController();
			entry.controller = controller;
			const targetKey = `entity:${entry.id}`;
			const sources = active.views ?? [];
			const sampledPins = [
				...new Set(sources.flatMap((source) => (source.pin === undefined ? [] : [source.pin]))),
			];
			const requestGeneration = beginFinishOutcomeRequest();
			if (active.finishKey !== undefined) {
				options.onFinishOutcome?.({
					targetKey,
					finishKey: active.finishKey,
					state: 'pending',
					issues: [],
					sampledPins,
					requestGeneration,
				});
			}
			track(
				acquireFinishViews(
					sources,
					look.scope,
					controller.signal,
					options.viewGeneration?.() ?? undefined,
				)
					.then((lease) => {
						if (entry.controller === controller) entry.controller = null;
						if (disposed || id !== entry.generation) {
							lease.release();
							return;
						}
						const named = new Set((active.views ?? []).map((source) => source.view));
						const complete =
							lease.issues.length === 0 && Object.keys(lease.views).length === named.size;
						if (active.finishKey !== undefined) {
							options.onFinishOutcome?.({
								targetKey,
								finishKey: active.finishKey,
								state: classifyFinishViewIssues(lease.issues, complete),
								issues: lease.issues,
								sampledPins,
								requestGeneration,
							});
						}
						if (!complete && import.meta.env.DEV) {
							for (const issue of lease.issues)
								console.warn(`[scene-model] ${entry.id}: ${issue.code}`, issue);
						}
						try {
							show(entry, current, look, complete, complete ? lease : null);
						} catch (error) {
							lease.release();
							throw error;
						} finally {
							if (!complete) lease.release();
						}
					})
					.catch(() => undefined),
			);
			return;
		}
		if (active.finishKey !== undefined) {
			// Retire any older incident when the Finish no longer samples images.
			options.onFinishOutcome?.({
				targetKey: `entity:${entry.id}`,
				finishKey: active.finishKey,
				state: 'ready',
				issues: [],
				sampledPins: [],
				requestGeneration: beginFinishOutcomeRequest(),
			});
		}
		if (look.scope === null) show(entry, current, look, false);
		track(
			loadEffectiveTextures(active, look.scope)
				.catch(() => undefined)
				.then((result) => {
					if (disposed || id !== entry.generation) return;
					show(entry, current, look, texturesReady(result));
				}),
		);
	}

	/** Begin loading the entity's bytes. The arrival mounts only under this token. */
	function startLoad(entry: Entry, support: SceneModelSupport, url: string): void {
		loader ??= support.createLoader();
		const token = entry.gate.begin();
		const lease = loader.acquire(url, entry.item.assetId);
		entry.lease = lease;
		track(
			lease.ready.then(
				(loaded) => {
					if (disposed || !entry.gate.accepts(token)) return;
					entry.arrival = {
						token,
						url,
						support,
						template: loaded.template,
						animationNames: loaded.animationNames,
						parts: loaded.parts ?? { kind: 'unqualified' },
					};
					present(entry);
				},
				(error: unknown) => {
					if (disposed || !entry.gate.accepts(token)) return;
					const message = error instanceof Error ? error.message : String(error);
					setState(entry, { status: 'failed', error: message });
					if (import.meta.env.DEV) {
						console.warn(`[scene-model] Failed to load ${entry.item.assetId} from ${url}`, error);
					}
				},
			),
		);
	}

	/** Start the entity's load once the support is here; report what it shows meanwhile. */
	function ensureLoad(entry: Entry, context: SceneModelContext): boolean {
		if (entry.url === null) {
			if (entry.state.status !== 'fallback') setState(entry, { status: 'fallback' });
			return false;
		}
		if (entry.lease !== null) return false;
		if (entry.state.status !== 'loading') setState(entry, { status: 'loading' });
		if (context.support === null) return false;
		startLoad(entry, context.support, entry.url);
		return true;
	}

	function build(item: SceneModelItem, context: SceneModelContext): Entry {
		countWork('representation:scene-model-entry');
		const root = new Group();
		root.name = `SceneEntity:${item.id}`;
		const placement = new Group();
		const presentation = new Group();
		placement.add(presentation);
		root.add(placement);
		const source = sourceOfEntry(item, context);
		const reflection = modelReflection(context, item);
		const entry: Entry = {
			reflection,
			loadedBounds: null,
			context,
			id: item.id,
			caster: `model-host:${nextModelEntityId()}`,
			root,
			placement,
			presentation,
			gate: createArrivalGate(),
			item,
			source: source.key,
			url: source.url,
			style: styleOf(item, context, reflection),
			scope: context.scope,
			fallback: null,
			lease: null,
			arrival: null,
			realization: null,
			views: null,
			controller: null,
			generation: 0,
			shown: null,
			glowValue: glowValueOf(item),
			glowIssue: undefined,
			textured: false,
			state: { status: source.url === null ? 'fallback' : 'loading' },
			unregister: null,
		};
		placeEntry(entry, item);
		presentation.rotation.set(...item.presentation.rotation);
		presentation.scale.setScalar(item.presentation.scale);
		buildFallbackEntry(entry, options.geometry, (material) => options.store.acquire(material));
		object3d.add(root);
		entry.unregister = options.onRoot?.(item.id, root) ?? null;
		options.onState?.(entry.id, entry.state);
		return entry;
	}

	function release(entry: Entry): void {
		releaseSource(entry);
		releaseFallbackEntry(entry);
		entry.unregister?.();
		entry.unregister = null;
		entry.root.removeFromParent();
	}

	function refreshReflection(context: SceneModelContext): number {
		let changed = 0;
		for (const entry of entries.values()) {
			entry.context = context;
			const reflection = modelReflection(context, entry.item, entry.loadedBounds);
			if (entry.reflection === reflection) continue;
			entry.reflection = reflection;
			entry.style = styleOf(entry.item, context, reflection);
			present(entry);
			changed += 1;
		}
		return changed;
	}

	return {
		object3d,

		refreshReflection,

		update(items, context) {
			if (disposed) throw new Error('the scene model representation has been disposed');
			if (
				previous !== null &&
				previous.items === items &&
				previous.context.support === context.support &&
				previous.context.urls === context.urls &&
				previous.context.scope === context.scope &&
				previous.context.reflectionLayout === context.reflectionLayout
			) {
				return {
					items: entries.size,
					built: 0,
					kept: entries.size,
					moved: 0,
					replaced: 0,
					refallbacked: 0,
					restyled: 0,
					loads: 0,
					released: 0,
				};
			}
			previous = { items, context };
			let built = 0;
			let kept = 0;
			let moved = 0;
			let replaced = 0;
			let refallbacked = 0;
			let restyled = 0;
			let loads = 0;
			const present_ = new Set<string>();

			for (const item of items) {
				present_.add(item.id);
				const existing = entries.get(item.id);
				if (existing === undefined) {
					const entry = build(item, context);
					entries.set(item.id, entry);
					built += 1;
					if (ensureLoad(entry, context)) loads += 1;
					continue;
				}
				const entry = existing;
				const before = entry.item;
				const source = sourceOfEntry(item, context);
				const reflection = modelReflection(context, item);
				const style = styleOf(item, context, reflection);
				let touched = false;
				entry.item = item;

				if (before.placementKey !== item.placementKey) {
					placeEntry(entry, item);
					moved += 1;
					touched = true;
				}
				if (entry.source !== source.key) {
					releaseSource(entry);
					entry.source = source.key;
					entry.url = source.url;
					entry.presentation.rotation.set(...item.presentation.rotation);
					entry.presentation.scale.setScalar(item.presentation.scale);
					replaced += 1;
					touched = true;
				}
				if (syncFallback(entry)) {
					refallbacked += 1;
					touched = true;
				}
				if (entry.realization !== null && drawnFlags(before) !== drawnFlags(item)) {
					options.casters.publish({ kind: 'changed', entity: entry.caster });
				}
				if (entry.style !== style) {
					entry.style = style;
					entry.reflection = reflection;
					entry.scope = context.scope;
					present(entry);
					restyled += 1;
					touched = true;
				}
				if (applyGlowEdit(entry, before, item)) touched = true;
				if (ensureLoad(entry, context)) {
					loads += 1;
					touched = true;
				}
				if (!touched) kept += 1;
			}

			let released = 0;
			for (const [id, entry] of entries) {
				if (present_.has(id)) continue;
				release(entry);
				entries.delete(id);
				released += 1;
			}

			return {
				items: entries.size,
				built,
				kept,
				moved,
				replaced,
				refallbacked,
				restyled,
				loads,
				released,
			};
		},

		objectOf(id) {
			return entries.get(id)?.root ?? null;
		},

		stateOf(id) {
			return entries.get(id)?.state ?? null;
		},

		loaderStats() {
			return loader?.stats() ?? null;
		},

		reloadTextures() {
			if (disposed) return;
			for (const entry of entries.values()) {
				// An unfinished Finish acquisition follows a Retry by itself.
				if (entry.arrival === null || entry.item.look === null) continue;
				if (entry.textured || entry.controller !== null) continue;
				present(entry);
			}
		},

		async idle() {
			// An arrival enqueues its texture completion, so drain until nothing is pending.
			while (pending.size > 0) await Promise.all([...pending]);
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			previous = null;
			for (const entry of entries.values()) release(entry);
			entries.clear();
			// After every instance is released: the templates are no longer drawn.
			loader?.dispose();
			loader = null;
		},
	};
}
