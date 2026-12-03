/**
 * The base a Finish patch may move its Finish to, and the resources that move
 * with it.
 *
 * A Swap names a catalogue base. A recipe revision names one immutable material
 * definition, admitted through the same staging as registration, so the Finish
 * keeps its identity, reach, sparse overrides and assignment-local alignment.
 * A definition the patch leaves behind goes with its last Finish, exactly as
 * Finish removal collects it.
 */
import { catalogueRecipe } from '../../materials/catalogue';
import { type Recipe } from '../../materials/types';
import { type PlannerRequest } from '../../f4/types';
import { type MaterialId, type SceneMaterialInstance, type SceneTextureAsset } from '../../scene';
import { type ShapeReader } from '../../strict-shape';
import {
	type DependencyLockEntry,
	type ProjectEnvelope,
	type TypedResource,
} from '../../units/types';
import { materialCandidateScopeProblem } from './assignment';
import { type Result } from './context';
import {
	isStagedDefinition,
	stageMaterialDefinition,
	type StagedMaterialDefinition,
} from './definition';
import { materialBaseOf } from './model';
import { materialRecipesOf, refuse, type FinishPlannerOptions } from './shared';
import { readRegisterImages, type RegisterImageInput } from './targets';

export type PatchBase = { readonly catalogue: MaterialId } | { readonly material: string };

export type PatchBaseRead = {
	readonly swapBase: PatchBase | null;
	readonly revision: {
		readonly recipeHash: string;
		readonly recipe: unknown;
		readonly images: readonly RegisterImageInput[];
	} | null;
};

/** Read the optional `$.payload.base`: a catalogue Swap or a revised definition. */
export function readPatchBase(reader: ShapeReader, raw: unknown): PatchBaseRead | Result {
	if (raw === undefined) return { swapBase: null, revision: null };
	if (typeof raw === 'object' && raw !== null && 'material' in raw) {
		const record = reader.object(raw, '$.payload.base', ['material']);
		const material =
			record === null
				? null
				: reader.object(record.material, '$.payload.base.material', [
						'recipeHash',
						'recipe',
						'images',
					]);
		const at = '$.payload.base.material';
		const recipeHash =
			material === null ? null : reader.string(material.recipeHash, `${at}.recipeHash`);
		const images =
			material === null ? null : readRegisterImages(reader, material.images, `${at}.images`);
		if (material === null || recipeHash === null || images === null || reader.issues.length > 0) {
			return refuse(reader.issues[0]?.message ?? 'A revised base names one material definition.');
		}
		return {
			swapBase: { material: recipeHash },
			revision: { recipeHash, recipe: material.recipe, images },
		};
	}
	const record = reader.object(raw, '$.payload.base', ['catalogue']);
	const catalogue =
		record === null ? null : reader.opaqueId(record.catalogue, '$.payload.base.catalogue');
	if (catalogue === null || reader.issues.length > 0) {
		return refuse(reader.issues[0]?.message ?? 'A swap names one catalogue base.');
	}
	if (catalogueRecipe(catalogue) === undefined)
		return refuse('That curated material does not exist.', 'unknown-catalogue');
	return { swapBase: { catalogue: catalogue as MaterialId }, revision: null };
}

export function isPatchBaseRead(value: PatchBaseRead | Result): value is PatchBaseRead {
	return 'swapBase' in value;
}

/**
 * Stage a revised definition into the caller's working resources and return the
 * recipes the patch resolves against, including the staged one.
 */
export function stagePatchBase(input: {
	readonly read: PatchBaseRead;
	readonly request: PlannerRequest<ProjectEnvelope>;
	readonly options: FinishPlannerOptions;
	readonly envelope: ProjectEnvelope;
	readonly resources: TypedResource[];
	readonly textures: SceneTextureAsset[];
	readonly addedTextureResources: TypedResource[];
}):
	| { readonly staged: StagedMaterialDefinition | null; readonly recipes: Map<string, Recipe> }
	| Result {
	const recipes = new Map(materialRecipesOf(input.envelope));
	const revision = input.read.revision;
	if (revision === null) return { staged: null, recipes };
	const staged = stageMaterialDefinition({
		request: input.request,
		options: input.options,
		recipeHash: revision.recipeHash,
		rawRecipe: revision.recipe,
		rawImages: revision.images,
		resources: input.resources,
		textures: input.textures,
		addedTextureResources: input.addedTextureResources,
		lockEntries: input.envelope.dependencyLock.entries,
	});
	if (!isStagedDefinition(staged)) return staged;
	recipes.set(staged.materialResource.id, staged.recipe);
	return { staged, recipes };
}

/**
 * Check the patch's resource scope, then collect a definition the patch left
 * without a Finish. Returns the resources and lock to write, or `null` for each
 * one this patch leaves unchanged.
 */
export function settlePatchResources(input: {
	readonly envelope: ProjectEnvelope;
	readonly resources: readonly TypedResource[];
	readonly staged: StagedMaterialDefinition | null;
	readonly addedTextureIds: readonly string[];
	readonly releasedTextureIds: readonly string[];
	/** The in-place Finish's previous base, when this patch moved it. */
	readonly leftBase: SceneMaterialInstance | null;
	readonly materials: readonly SceneMaterialInstance[];
}):
	| {
			readonly resources: readonly TypedResource[] | null;
			readonly lockEntries: readonly DependencyLockEntry[] | null;
	  }
	| Result {
	const { envelope, staged } = input;
	const beforeLock = envelope.dependencyLock.entries;
	const addedLocks = staged?.addedLock === true ? [staged.materialLock] : [];
	let lockEntries = [...beforeLock, ...addedLocks];
	let resources = input.resources;
	const scopeProblem = materialCandidateScopeProblem(
		envelope.units.resources.data.resources,
		resources,
		beforeLock,
		lockEntries,
		new Set([
			...(staged?.addedMaterial === true ? [staged.materialResource.id] : []),
			...input.addedTextureIds,
		]),
		addedLocks,
		new Set(input.releasedTextureIds),
	);
	if (scopeProblem !== null) return refuse(scopeProblem, 'resource-scope');
	const dropped = input.leftBase === null ? null : materialBaseOf(input.leftBase);
	const collects =
		dropped !== null && !input.materials.some((instance) => materialBaseOf(instance) === dropped);
	if (collects) {
		resources = resources.filter(
			(resource) => !(resource.kind === 'material' && resource.id === dropped),
		);
		lockEntries = lockEntries.filter(
			(entry) => !(entry.domain === 'resource:material' && entry.subjectId === dropped),
		);
	}
	const resourcesChanged =
		input.addedTextureIds.length > 0 ||
		input.releasedTextureIds.length > 0 ||
		staged?.addedMaterial === true ||
		collects;
	return {
		resources: resourcesChanged ? resources : null,
		lockEntries: addedLocks.length > 0 || collects ? lockEntries : null,
	};
}

export function isSettledResources(
	value: ReturnType<typeof settlePatchResources>,
): value is Exclude<ReturnType<typeof settlePatchResources>, Result> {
	return !('kind' in value);
}
