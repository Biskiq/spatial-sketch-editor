/**
 * The retained Artwork handler of the Scene entity representation.
 *
 * `EntityArtwork.svelte` mounted one component, four meshes, four geometries and
 * up to six materials per Artwork. This handler draws the same result from the
 * Canvas stores:
 *
 * - **Geometry is shared by key.** The image is the store's `unit:plane` scaled
 *  to the image size; the frame ring, Mat ring and backing plate are keyed by
 *  the numbers they are built from. A Artworks of s distinct framed sizes hold
 *  1 + 3·s buffers.
 * - **Materials are store leases.** Frame, Mat and backing are Lambert surfaces
 *  keyed by colour and ghost state. The image surface is keyed by the loaded
 *  texture's own id, so two Artworks of one image share one material, and a
 *  replaced source can never reuse a material that still binds the old texture.
 * - **The image is a lease on the artwork scope.** The handler takes one lease
 *  per drawn source and gives it back when the source, the scope or the Artwork
 *  goes away. Nothing is drawn until the image arrives, and a failed image draws
 *  nothing and reports the error — the component's behaviour, unchanged.
 *
 * Three keys split an edit's work (see `SceneArtworkItem`): a placement edit
 * moves the retained group, a body edit rebuilds the meshes and their leases
 * while keeping the loaded image, and a source edit releases the image lease.
 *
 * **Transparent cast shadows.** An image with transparent texels carries the
 * `shadowAlpha: 0.5` mask on its one Lambert surface, so its shadow has the
 * image's silhouette while the colour pass still blends every texel. Moving
 * `alphaTest` onto the surface would give the same shadow but would also discard
 * texels below 0.5 in the colour pass, which the blended surface draws today. The
 * mask is realized by the store as r187's `maskShadowNode`, not as a second
 * depth/distance material.
 *
 */
import { Group, type Intersection, type Object3D, type Texture } from 'three';
import type { ArtworkAlphaResult } from './artwork/artwork-alpha';
import type { GeometryStore } from './resources/geometry-store';
import type { MaterialStore } from './resources/material-store';
import {
	buildArtworkBody,
	releaseArtworkBody,
	updateArtworkAppearance,
	type ArtworkBody,
} from './artwork/artwork-render-body';
import type { SceneArtworkImage, SceneArtworkItem } from './resources/scene-render-item';

/** A decoded image, as the artwork scope yields it. */
export type ArtworkImageLoad = {
	readonly texture: Texture;
	readonly transparent: boolean;
	readonly alpha?: { hit(u: number, v: number): ArtworkAlphaResult };
};

export type SceneRootRegistration = (
	id: string,
	root: Object3D,
	acceptHit?: (hit: Intersection) => boolean,
) => (() => void) | void;

/** One claim on a decoded image. `release` is idempotent. */
export type ArtworkImageLease = { readonly ready: Promise<ArtworkImageLoad>; release(): void };

/**
 * The image source a Canvas draws from: the Stage, Preview or release artwork
 * scope. A structural type, so this handler reads no authored-unit module.
 */
export type ArtworkImageSource = { acquire(image: SceneArtworkImage): ArtworkImageLease };

export type SceneArtworkRepresentationOptions = {
	readonly store: MaterialStore;
	readonly geometry: GeometryStore;
	/** The Stage placement ghost: translucent, casts and receives nothing. */
	readonly ghost?: boolean;
	readonly onRoot?: SceneRootRegistration;
	/** An Artwork's image arrived and its body is drawn. */
	readonly onArrival?: (id: string) => void;
	/** An Artwork's image could not be drawn. */
	readonly onError?: (message: string) => void;
};

/** What one update did, as counts. */
export type SceneArtworkStats = {
	/** Artworks the handler holds after the update, drawn or still arriving. */
	readonly items: number;
	/** New image leases taken (new Artwork, new source or new scope). */
	readonly sourced: number;
	/** Bodies rebuilt around an already loaded image. */
	readonly rebodied: number;
	/** Groups moved without any rebuild. */
	readonly moved: number;
	/** Artworks released because the Scene no longer has them. */
	readonly released: number;
	/**
	 * Drawn Artworks taken off screen to be re-sourced (new source or scope). The
	 * frame changed imperatively, so a consumer must invalidate.
	 */
	readonly detached: number;
};

export type SceneArtworkRepresentation = {
	readonly object3d: Group;
	update(items: readonly SceneArtworkItem[], scope: ArtworkImageSource | null): SceneArtworkStats;
	objectOf(id: string): Object3D | null;
	/** Resolves when no image is still arriving. Observation only. */
	idle(): Promise<void>;
	dispose(): void;
};

type Entry = {
	readonly id: string;
	readonly sourceKey: string;
	readonly scope: ArtworkImageSource | null;
	readonly group: Group;
	item: SceneArtworkItem;
	lease: ArtworkImageLease | null;
	loaded: ArtworkImageLoad | null;
	body: ArtworkBody | null;
	unregister: (() => void) | null;
	/** Cleared on release, so a late arrival cannot draw a released Artwork. */
	live: boolean;
};

function placeGroup(group: Group, item: SceneArtworkItem): void {
	group.position.set(...item.position);
	group.rotation.set(...item.rotation);
}

export function createSceneArtworkRepresentation(
	options: SceneArtworkRepresentationOptions,
): SceneArtworkRepresentation {
	const { store, geometry } = options;
	const ghost = options.ghost ?? false;
	const object3d = new Group();
	object3d.name = ghost ? 'SceneArtworkGhost' : 'SceneArtworks';
	const entries = new Map<string, Entry>();
	const pending = new Set<Promise<void>>();
	let previousItems: readonly SceneArtworkItem[] | null = null;
	let previousScope: ArtworkImageSource | null = null;
	let disposed = false;

	function detachBody(entry: Entry): ArtworkBody | null {
		entry.unregister?.();
		entry.unregister = null;
		const body = entry.body;
		entry.group.clear();
		entry.body = null;
		return body;
	}

	function rebuild(entry: Entry): void {
		const previous = detachBody(entry);
		draw(entry);
		if (previous !== null) releaseArtworkBody(previous);
	}

	function release(entry: Entry): void {
		entry.live = false;
		const body = detachBody(entry);
		entry.group.removeFromParent();
		if (body !== null) releaseArtworkBody(body);
		entry.loaded = null;
		entry.lease?.release();
		entry.lease = null;
	}

	function draw(entry: Entry): void {
		const loaded = entry.loaded;
		if (loaded === null) return;
		const body = buildArtworkBody(entry.group, entry.item, loaded, store, geometry, ghost);
		entry.body = body;
		if (entry.group.parent !== object3d) object3d.add(entry.group);
		if (!ghost) {
			entry.unregister =
				options.onRoot?.(
					entry.id,
					entry.group,
					(hit) =>
						hit.object !== body.image ||
						!loaded.transparent ||
						(hit.uv !== undefined && loaded.alpha?.hit(hit.uv.x, hit.uv.y) === 'visible'),
				) ?? null;
		}
	}

	function source(item: SceneArtworkItem, scope: ArtworkImageSource | null): Entry {
		const group = new Group();
		group.name = `SceneArtwork:${item.id}`;
		placeGroup(group, item);
		const entry: Entry = {
			id: item.id,
			sourceKey: item.sourceKey,
			scope,
			group,
			item,
			lease: null,
			loaded: null,
			body: null,
			unregister: null,
			live: true,
		};
		if (scope === null) return entry;
		const lease = scope.acquire(item.image);
		entry.lease = lease;
		const job = lease.ready.then(
			(loaded) => {
				if (disposed || !entry.live) return;
				entry.loaded = loaded;
				draw(entry);
				options.onArrival?.(entry.id);
			},
			(error: unknown) => {
				if (disposed || !entry.live) return;
				options.onError?.(
					error instanceof Error ? error.message : 'Artwork could not be displayed.',
				);
			},
		);
		pending.add(job);
		void job.then(() => pending.delete(job));
		return entry;
	}

	return {
		object3d,

		update(items, scope) {
			if (disposed) throw new Error('the scene artwork representation has been disposed');
			if (items === previousItems && scope === previousScope) {
				return { items: entries.size, sourced: 0, rebodied: 0, moved: 0, released: 0, detached: 0 };
			}
			previousItems = items;
			previousScope = scope;
			let sourced = 0;
			let rebodied = 0;
			let moved = 0;
			let detached = 0;
			const present = new Set<string>();
			for (const item of items) {
				present.add(item.id);
				const existing = entries.get(item.id);
				if (
					existing !== undefined &&
					existing.sourceKey === item.sourceKey &&
					existing.scope === scope
				) {
					const previous = existing.item;
					existing.item = item;
					if (previous.bodyKey !== item.bodyKey) {
						if (existing.loaded !== null) {
							rebuild(existing);
							rebodied += 1;
						}
					} else if (existing.body !== null && previous.appearanceKey !== item.appearanceKey) {
						updateArtworkAppearance(existing.body, existing.group, item, store, ghost);
						rebodied += 1;
					}
					if (previous.placementKey !== item.placementKey) {
						placeGroup(existing.group, item);
						moved += 1;
					}
					continue;
				}
				if (existing !== undefined) {
					if (existing.group.parent === object3d) detached += 1;
					release(existing);
				}
				entries.set(item.id, source(item, scope));
				sourced += 1;
			}
			let released = 0;
			for (const [id, entry] of entries) {
				if (present.has(id)) continue;
				release(entry);
				entries.delete(id);
				released += 1;
			}
			return { items: entries.size, sourced, rebodied, moved, released, detached };
		},

		objectOf(id) {
			return entries.get(id)?.group ?? null;
		},

		async idle() {
			while (pending.size > 0) await Promise.all([...pending]);
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			previousItems = null;
			previousScope = null;
			for (const entry of entries.values()) release(entry);
			entries.clear();
		},
	};
}
