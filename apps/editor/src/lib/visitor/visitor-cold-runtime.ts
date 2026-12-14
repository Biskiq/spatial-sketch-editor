/**
 * Store-free cold release preparation.
 *
 * Takes a saved document plus caller-supplied verified P20 bytes and returns a
 * detached scene, compiled geometry, graph and a read-only
 * release-scoped texture scope. Imports canonical packages directly; never
 * touches session stores, history, selection, gizmos, or mutable globals.
 *
 * Validation policy (exhaustive reference set):
 * - every scene texture URI is either a same-release P20 entry present in the
 *  manifest or an allowlisted shipped-static URI;
 * - `/local/`, package rewrite paths, `blob:`/`data:`, external URLs, unknown
 *  static paths and missing P20 refs are rejected, never pruned;
 * - every model asset and material ID resolves through the checked-in
 *  compatibility registry, so a later catalogue change cannot break an
 *  existing release;
 * - catalogue-implied texture dependencies (fallback/base materials) are
 *  included in the reference set.
 */
import {
	hasBlockingLayoutIssues,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import {
	artworkAssetUri,
	probeArtworkImage,
	type ArtworkImage,
} from '@portfolio/project-model/artwork';
import type { NavigationGraph, RuntimeScene } from '@portfolio/project-model/scene';
import { prepareUnitRuntime } from '@portfolio/project-model/units';
import {
	MATERIAL_NEUTRAL_BASE_ID,
	finishTextureBindings,
	isPbrRecipe,
	isProceduralRecipe,
	materialDeliveryContribution,
	materialImageIndex,
	mergeImageIndexes,
	shippedImageIndex,
	type Finish,
	type MaterialDeliverySubject,
	type MaterialRuntimeIndex,
} from '@portfolio/project-model/materials';
import { surfaceKey } from '@portfolio/layout-core/plan';
import {
	getShippedMaterialById,
	getShippedModelByAssetId,
	isAllowedShippedTextureUri,
	isKnownShippedAssetId,
	isKnownShippedMaterialId,
	isShippedFallback,
} from './shipped-static-registry';
import {
	createReleaseTextureScope,
	type ReleaseBytesEntry,
	type ReleaseTextureScope,
} from './visitor-texture-scope';

import { createArtworkScope, type ArtworkScope } from '$lib/render/artwork/artwork-scope';

export type ColdReleaseManifest = {
	releaseId: string;
	bytesByUri: ReadonlyMap<string, ReleaseBytesEntry>;
};

export type ColdReleaseBundle = {
	releaseId: string;
	projectId: string;
	projectName: string;
	scene: RuntimeScene;
	geometry: CompiledLayoutGeometry;
	graph: NavigationGraph;
	textureScope: ReleaseTextureScope;
	artworkScope: ArtworkScope;
	dispose: () => void;
};

export type ColdReleaseIssue = { path: string; message: string };

const PROJECT_ASSET_PATTERN = /^\/project-assets\/[A-Za-z0-9_-]+$/;
const PACKAGE_REWRITE_PATTERN = /^\/textures\/package-[0-9a-f]{12}\/[^?#]+$/;
const LOCAL_BINARY_PATTERN = /^\/local\/[0-9a-f]{12}\/[^?#]+$/;

function isProjectAssetUri(uri: string): boolean {
	return PROJECT_ASSET_PATTERN.test(uri);
}

function isSessionLocalUri(uri: string): boolean {
	return PACKAGE_REWRITE_PATTERN.test(uri) || LOCAL_BINARY_PATTERN.test(uri);
}

/**
 * Root-relative, query-free, traversal-free texture URI check. Exported for
 * parity testing against the canonical `isSafeTextureUri` — the duplication
 * is deliberate (this module must not import app facades), and the parity
 * test fails on drift.
 */
export function isRootRelativeSafe(uri: string): boolean {
	if (!uri.startsWith('/') || uri.startsWith('//')) return false;
	if (uri.includes('\\') || uri.includes('?') || uri.includes('#')) return false;
	let decoded = uri;
	for (let depth = 0; depth < 8; depth += 1) {
		let next: string;
		try {
			next = decodeURIComponent(decoded);
		} catch {
			return false;
		}
		if (next === decoded) break;
		decoded = next;
		if (depth === 7) return false;
	}
	if (!decoded.startsWith('/') || decoded.startsWith('//')) return false;
	if (/[\u0000-\u001f\u007f]/.test(decoded)) return false;
	return decoded.split('/').every((segment) => segment !== '.' && segment !== '..');
}

const COLD_SCENE_OPTIONS = {
	isKnownAssetId: (assetId: string) => isKnownShippedAssetId(assetId),
	isKnownMaterialId: (materialId: string) =>
		materialId === MATERIAL_NEUTRAL_BASE_ID || isKnownShippedMaterialId(materialId),
	isSceneObjectFallback: (value: unknown) => isShippedFallback(value),
	isSafeTextureUri: (uri: string) => isRootRelativeSafe(uri),
};

/**
 * Build the exhaustive delivery reference set and return blocking issues.
 * Pure; no IO, no store reads beyond the supplied manifest map.
 */
export function validateColdReleaseReferences(input: {
	scene: {
		textures: Array<{ id: string; name: string; uri: string }>;
		materials: Array<Finish>;
		entities: Array<{
			kind: string;
			source?: ArtworkImage;
			assetId?: string;
			materialInstanceId?: string | null;
			materialId?: string;
		}>;
		materialIndex?: MaterialRuntimeIndex;
	};
	manifest: ColdReleaseManifest;
}): ColdReleaseIssue[] {
	const issues: ColdReleaseIssue[] = [];
	const textureById = new Map(input.scene.textures.map((texture) => [texture.id, texture]));

	for (const [index, texture] of input.scene.textures.entries()) {
		const path = `$.scene.textures[${index}]`;
		const uri = texture.uri;
		if (isProjectAssetUri(uri)) {
			const entry = input.manifest.bytesByUri.get(uri);
			if (!entry || entry.bytes.byteLength === 0) {
				issues.push({ path, message: `P20 texture "${texture.name}" is missing release bytes` });
			}
			continue;
		}
		if (isSessionLocalUri(uri) || uri.startsWith('/local/')) {
			issues.push({
				path,
				message: `Session-local texture "${texture.name}" cannot ship in a release`,
			});
			continue;
		}
		if (isAllowedShippedTextureUri(uri)) continue;
		if (!isRootRelativeSafe(uri) || uri.startsWith('blob:') || uri.startsWith('data:')) {
			issues.push({ path, message: `Texture "${texture.name}" uses an unsupported source` });
			continue;
		}
		issues.push({
			path,
			message: `Texture "${texture.name}" is not a release P20 asset or allowlisted shipped resource`,
		});
	}

	for (const [index, material] of input.scene.materials.entries()) {
		const path = `$.scene.materials[${index}]`;
		if ('catalogue' in material.base) {
			if (
				material.base.catalogue !== MATERIAL_NEUTRAL_BASE_ID &&
				getShippedMaterialById(material.base.catalogue) === undefined
			) {
				issues.push({ path, message: `Unknown base material "${material.base.catalogue}"` });
			}
		} else {
			const definition = input.scene.materialIndex?.definitions.get(material.base.material);
			if (definition === undefined) {
				issues.push({ path, message: `Missing material definition "${material.base.material}"` });
			} else if (isPbrRecipe(definition)) {
				for (const role of ['color', 'normal', 'roughness', 'occlusion', 'metalness'] as const) {
					const binding = definition.maps[role];
					if (binding === undefined) continue;
					const image = input.scene.materialIndex?.definitionImages
						.get(material.base.material)
						?.find((entry) => entry.hash === binding.image);
					if (image === undefined) {
						issues.push({ path, message: `Missing material image "${binding.image}"` });
						continue;
					}
					if ('shipped' in image.source) {
						if (!isAllowedShippedTextureUri(image.source.shipped)) {
							issues.push({
								path,
								message: `Material image "${image.hash}" is not an allowlisted shipped resource`,
							});
						}
						continue;
					}
					const texture = textureById.get(image.source.textureId);
					if (texture === undefined) {
						issues.push({
							path,
							message: `Material image "${image.hash}" names an unknown texture`,
						});
					} else if (
						isProjectAssetUri(texture.uri) &&
						!input.manifest.bytesByUri.get(texture.uri)?.bytes.byteLength
					) {
						issues.push({
							path,
							message: `Material image "${image.hash}" is missing release bytes`,
						});
					}
				}
			}
		}
		// Every map binding names a Scene texture record, so the release's texture
		// reference set covers every Finish override through the canonical walker.
		for (const binding of finishTextureBindings(material)) {
			if (!textureById.has(binding.textureId)) {
				issues.push({
					path: `${path}.overrides.maps.${binding.role}.image.textureId`,
					message: `Unknown finish map "${binding.textureId}"`,
				});
			}
		}
	}

	const materialById = new Map(input.scene.materials.map((material) => [material.id, material]));
	for (const [index, entity] of input.scene.entities.entries()) {
		// Publication admits no native form yet: T4 owns any admission, so a form
		// must be a blocking issue rather than something a release ships by omission.
		if (entity.kind === 'artwork') {
			const source = entity.source;
			const entry =
				source === undefined
					? undefined
					: input.manifest.bytesByUri.get(artworkAssetUri(source.assetId));
			try {
				if (!source || !entry?.sha256) throw new Error();
				const dimensions = probeArtworkImage(entry.bytes);
				if (
					dimensions.mime !== entry.mime ||
					dimensions.pixelWidth !== source.pixelWidth ||
					dimensions.pixelHeight !== source.pixelHeight
				)
					throw new Error();
			} catch {
				issues.push({
					path: `$.scene.entities[${index}].source`,
					message: 'Artwork image is missing or invalid in this release.',
				});
			}
			continue;
		}
		if (entity.kind === 'form' || entity.kind === 'assembly') {
			issues.push({
				path: `$.scene.entities[${index}]`,
				message: 'Native forms are not admitted for publication',
			});
			continue;
		}
		if (entity.kind !== 'model' && entity.kind !== 'primitive') continue;
		const path = `$.scene.entities[${index}]`;
		if (
			entity.kind === 'model' &&
			entity.assetId !== undefined &&
			getShippedModelByAssetId(entity.assetId) === undefined
		) {
			issues.push({ path, message: `Unknown model asset "${entity.assetId}"` });
		}
		const instanceId = entity.materialInstanceId ?? null;
		const fallbackId = entity.kind === 'primitive' ? entity.materialId : undefined;
		const materialIds = new Set<string>();
		if (instanceId) {
			const instance = materialById.get(instanceId);
			if (!instance) {
				issues.push({ path, message: `Unknown material instance "${instanceId}"` });
			} else {
				const base = 'catalogue' in instance.base ? instance.base.catalogue : null;
				if (base !== null && base !== MATERIAL_NEUTRAL_BASE_ID) materialIds.add(base);
			}
		}
		if (fallbackId && fallbackId !== MATERIAL_NEUTRAL_BASE_ID) materialIds.add(fallbackId);
		if (entity.kind === 'model' && materialIds.size === 0) materialIds.add('paper-aged');
		for (const materialId of materialIds) {
			const shipped = getShippedMaterialById(materialId);
			if (!shipped) {
				issues.push({ path, message: `Unknown catalogue material "${materialId}"` });
				continue;
			}
			for (const textureUri of shipped.textureUris) {
				if (!isAllowedShippedTextureUri(textureUri)) {
					issues.push({
						path,
						message: `Catalogue material "${materialId}" needs retained bytes for ${textureUri}`,
					});
				}
			}
		}
	}

	return issues;
}

/**
 * Compose a detached, validated cold bundle. Throws on invalid input without
 * leaking object URLs. Call `dispose` on unmount/failure to revoke release
 * URLs. Aborts early when `signal` is already aborted.
 */
export function composeColdReleaseBundle(input: {
	/** The released F.2 envelope; the only source format a release may carry. */
	document: unknown;
	manifest: ColdReleaseManifest;
	signal?: AbortSignal;
}): ColdReleaseBundle {
	const { document, manifest, signal } = input;
	if (signal?.aborted) throw new Error('Release preparation was cancelled');
	if (!manifest.releaseId.trim()) throw new Error('Release requires a releaseId');

	const prepared = prepareUnitRuntime(document, COLD_SCENE_OPTIONS as never);
	if (prepared.kind === 'rejected') {
		throw new Error(prepared.issues[0]?.message ?? 'Project validation failed');
	}
	if (signal?.aborted) throw new Error('Release preparation was cancelled');

	// Executable closure blocks release exactly as it blocks F4 acceptance and
	// Save; the editor may still show the source read-only for repair.
	const closure = prepared.closure[0];
	if (closure !== undefined) {
		throw new Error(`Project cannot execute: ${closure.message}`);
	}
	if (signal?.aborted) throw new Error('Release preparation was cancelled');

	if (hasBlockingLayoutIssues(prepared.issues)) {
		throw new Error(prepared.issues[0]?.message ?? 'Layout geometry is invalid');
	}
	if (signal?.aborted) throw new Error('Release preparation was cancelled');

	const name = prepared.envelope.name.trim();
	if (!name) throw new Error('Project name cannot be empty');
	if (!prepared.envelope.id) throw new Error('Project is not ready for release');

	const projectId = prepared.envelope.id;
	const runtimeScene = prepared.runtimeScene;
	// The navigation graph is the Camera unit's own connectivity, prepared by the
	// one unit runtime; the released Scene no longer carries a navigation graph.
	const graph = prepared.graph;

	const referenceIssues = validateColdReleaseReferences({
		scene: {
			textures: runtimeScene.textures,
			materials: runtimeScene.materials,
			...(runtimeScene.materialIndex === undefined
				? {}
				: { materialIndex: runtimeScene.materialIndex }),
			entities: runtimeScene.entities as Array<{
				kind: string;
				source?: ArtworkImage;
				assetId?: string;
				materialInstanceId?: string | null;
				materialId?: string;
			}>,
		},
		manifest,
	});
	if (referenceIssues.length > 0) {
		throw new Error(referenceIssues[0]!.message);
	}
	if (signal?.aborted) throw new Error('Release preparation was cancelled');

	// The pure material projection is an input to drawing, not a renderer
	// concern. Its image pins must agree exactly with the downloaded manifest
	// bytes: a successful HTTP read without a digest is not verification.
	const finishById = new Map(runtimeScene.materials.map((finish) => [finish.id, finish]));
	const subjects: MaterialDeliverySubject[] = [];
	for (const assignment of runtimeScene.surfaceFinishes ?? []) {
		const subject = `surface:${surfaceKey(assignment.surface)}`;
		if ('materialInstanceId' in assignment.finish) {
			const finish = finishById.get(assignment.finish.materialInstanceId);
			if (finish !== undefined) subjects.push({ subject, finish, palette: runtimeScene.palette });
		} else {
			subjects.push({
				subject,
				catalogue: assignment.finish.materialId,
				palette: runtimeScene.palette,
			});
		}
	}
	for (const entity of runtimeScene.entities) {
		const materialInstanceId =
			'materialInstanceId' in entity ? entity.materialInstanceId : undefined;
		const finish =
			materialInstanceId === undefined ? undefined : finishById.get(materialInstanceId);
		if (finish !== undefined) {
			subjects.push({ subject: `entity:${entity.id}`, finish, palette: runtimeScene.palette });
		} else if ('materialId' in entity && typeof entity.materialId === 'string') {
			subjects.push({
				subject: `entity:${entity.id}`,
				catalogue: entity.materialId,
				palette: runtimeScene.palette,
			});
		}
	}
	const pinsByHash = new Map(
		(prepared.envelope.units.resources.data.resources ?? [])
			.filter((resource) => resource.kind === 'texture' && resource.pin !== null)
			.map((resource) => [
				resource.pin!.hash,
				{ mime: resource.pin!.mime, size: resource.pin!.size },
			]),
	);
	const materialImages = runtimeScene.materialIndex?.images ?? [];
	const delivery = materialDeliveryContribution({
		definitions: runtimeScene.materialIndex?.definitions ?? new Map(),
		definitionImages: runtimeScene.materialIndex?.definitionImages ?? new Map(),
		imageIndex: mergeImageIndexes(shippedImageIndex(), materialImageIndex(materialImages)),
		projectImagePins: pinsByHash,
		subjects,
	});
	if (delivery.issues.length > 0) {
		const issue = delivery.issues[0]!;
		throw new Error(
			`${issue.code} at ${issue.path}: ${issue.action ?? 'Material delivery is incomplete.'}`,
		);
	}
	const textureById = new Map(runtimeScene.textures.map((texture) => [texture.id, texture]));
	for (const pin of delivery.imagePins) {
		if (!('textureId' in pin.source)) continue;
		const texture = textureById.get(pin.source.textureId);
		const entry = texture === undefined ? undefined : manifest.bytesByUri.get(texture.uri);
		if (
			entry === undefined ||
			entry.sha256 !== pin.hash ||
			entry.mime !== pin.mime ||
			entry.bytes.byteLength !== pin.size
		) {
			throw new Error(
				`Material image "${pin.hash}" does not match its verified release manifest entry`,
			);
		}
	}
	if (signal?.aborted) throw new Error('Release preparation was cancelled');

	const textureUris = new Set(runtimeScene.textures.map((texture) => texture.uri));
	const textureScope = createReleaseTextureScope({
		releaseId: manifest.releaseId,
		bytesByUri: new Map([...manifest.bytesByUri].filter(([uri]) => textureUris.has(uri))),
	});

	const artworkBytes = new Map<string, ReleaseBytesEntry>();
	for (const entity of runtimeScene.entities) {
		if (entity.kind !== 'artwork' || artworkBytes.has(entity.source.assetId)) continue;
		const entry = manifest.bytesByUri.get(artworkAssetUri(entity.source.assetId))!;
		artworkBytes.set(entity.source.assetId, { ...entry, bytes: Uint8Array.from(entry.bytes) });
	}
	const artworkScope = createArtworkScope(async (image) => {
		const entry = artworkBytes.get(image.assetId);
		if (!entry) throw new Error('Artwork image is missing in this release.');
		return entry;
	});
	let disposed = false;
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		textureScope.dispose();
		artworkScope.dispose();
		artworkBytes.clear();
	};

	return {
		releaseId: manifest.releaseId,
		projectId,
		projectName: name,
		scene: runtimeScene,
		geometry: prepared.geometry,
		graph,
		textureScope,
		artworkScope,
		dispose,
	};
}
