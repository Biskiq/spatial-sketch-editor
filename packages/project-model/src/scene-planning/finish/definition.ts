/**
 * The one admission of an immutable material definition into a Finish write.
 *
 * Registration and a Finish patch that moves its base to a revised recipe both
 * stage the definition here: the digest proof, the strict recipe and closure
 * read, reuse of an identical vendored definition, image staging and the
 * `resource:material` lock. Neither planner spells its own copy.
 */
import { expectedMaterialLockCapability } from '../../materials/family';
import { readMaterialDefinition } from '../../materials/definition';
import { EMPTY_MATERIAL_PROOF, verifyMaterialDigest } from '../../materials/proof';
import { readRecipe } from '../../materials/read';
import { type Recipe } from '../../materials/types';
import { type PlannerRequest } from '../../f4/types';
import { type SceneTextureAsset } from '../../scene';
import {
	type DependencyLockEntry,
	type ProjectEnvelope,
	type TypedResource,
} from '../../units/types';
import { type Result } from './context';
import { refuse, type FinishPlannerOptions } from './shared';
import { stageMaterialImage, type RegisterImageInput } from './targets';

export type StagedMaterialDefinition = {
	readonly recipe: Recipe;
	readonly materialResource: TypedResource;
	readonly addedMaterial: boolean;
	readonly materialLock: DependencyLockEntry;
	readonly addedLock: boolean;
};

/**
 * Stage `recipeHash` as a material definition. `resources`, `textures` and
 * `addedTextureResources` are the caller's working copies and are extended in
 * place; the caller still runs its resource-scope check over the result.
 */
export function stageMaterialDefinition(input: {
	readonly request: PlannerRequest<ProjectEnvelope>;
	readonly options: FinishPlannerOptions;
	readonly recipeHash: string;
	readonly rawRecipe: unknown;
	readonly rawImages: readonly RegisterImageInput[];
	readonly resources: TypedResource[];
	readonly textures: SceneTextureAsset[];
	readonly addedTextureResources: TypedResource[];
	readonly lockEntries: readonly DependencyLockEntry[];
}): StagedMaterialDefinition | Result {
	const { recipeHash, rawImages, resources } = input;
	const recipeRead = readRecipe(input.rawRecipe);
	if (!recipeRead.success) {
		return refuse(
			recipeRead.issues[0]?.action ?? 'The material recipe is not admissible.',
			'invalid-value',
		);
	}
	const recipe = recipeRead.recipe;
	const proof = input.options.materialProof?.(input.request) ?? EMPTY_MATERIAL_PROOF;
	const verification = verifyMaterialDigest(proof, recipeHash, recipe);
	if (!verification.ok) {
		return refuse(
			verification.issue.action ??
				'That recipe digest was not verified for these exact canonical bytes. Re-import the material.',
			'material-digest-mismatch',
		);
	}
	const definitionRead = readMaterialDefinition({
		recipe,
		images: rawImages.map((image) => ({ hash: image.hash, source: image.source })),
	});
	if (!definitionRead.success) {
		return refuse(
			definitionRead.issues[0]?.action ?? 'The material definition is not admissible.',
			'invalid-value',
		);
	}
	const definition = definitionRead.definition;
	const existingMaterial = resources.find(
		(resource) => resource.kind === 'material' && resource.id === recipeHash,
	);
	// A digest already vendored under different local IDs reuses its verified
	// mapping: the recipe bytes are the same, and the existing definition
	// already covers exactly those digests with closure-checked pins. The new
	// request's local IDs are destination hints, not a second definition.
	let effectiveDefinition = definition;
	const reusesDefinition = existingMaterial !== undefined;
	if (reusesDefinition) {
		if (existingMaterial.material === undefined) {
			return refuse(
				'That material identity is already used by another resource kind.',
				'material-definition-conflict',
			);
		}
		if (JSON.stringify(existingMaterial.material.recipe) !== JSON.stringify(recipe)) {
			return refuse(
				'That material identity already has a different definition.',
				'material-definition-conflict',
			);
		}
		const existingHashes = new Set(existingMaterial.material.images.map((image) => image.hash));
		if (definition.images.some((image) => !existingHashes.has(image.hash))) {
			return refuse(
				'That material identity does not cover these image digests.',
				'material-definition-conflict',
			);
		}
		effectiveDefinition = existingMaterial.material;
	}
	for (const image of rawImages) {
		const staged = stageMaterialImage(
			image,
			input.textures,
			resources,
			input.addedTextureResources,
			!reusesDefinition,
		);
		if (staged !== null) return refuse(staged.message, staged.code);
	}

	const requestedDefinition = { recipe, images: effectiveDefinition.images };
	let materialResource: TypedResource;
	let addedMaterial = false;
	if (existingMaterial === undefined) {
		materialResource = {
			kind: 'material',
			id: recipeHash,
			contentRevision: recipeHash,
			pin: null,
			unresolved: null,
			material: requestedDefinition,
		};
		resources.push(materialResource);
		addedMaterial = true;
	} else {
		if (JSON.stringify(existingMaterial.material) !== JSON.stringify(requestedDefinition)) {
			return refuse(
				'That material identity already has a different definition.',
				'material-definition-conflict',
			);
		}
		materialResource = existingMaterial;
	}
	const materialLock: DependencyLockEntry = {
		domain: 'resource:material',
		subjectKind: 'resource',
		subjectId: recipeHash,
		instancePath: [],
		contentRevision: recipeHash,
		requiredCapabilities: [expectedMaterialLockCapability(recipe.profile)],
		pin: null,
	};
	const existingLock = input.lockEntries.find(
		(entry) => entry.domain === 'resource:material' && entry.subjectId === recipeHash,
	);
	if (existingLock !== undefined && JSON.stringify(existingLock) !== JSON.stringify(materialLock)) {
		return refuse(
			'That material identity already has a different dependency lock.',
			'lock-conflict',
		);
	}
	return {
		recipe,
		materialResource,
		addedMaterial,
		materialLock,
		addedLock: existingLock === undefined,
	};
}

export function isStagedDefinition(
	value: StagedMaterialDefinition | Result,
): value is StagedMaterialDefinition {
	return 'materialLock' in value;
}
