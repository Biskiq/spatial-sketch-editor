/**
 * One bound Finish's portable plan projected for the renderer.
 *
 * The projection is the same for every family: the owning contract decides
 * which roles and entries exist, and this module only names their views and
 * copies their transforms. A treated cutout keeps its colour carrier entry and
 * marks the plan carrier-only; every other Treatment keeps no entry at all.
 */
import {
	finishSamplingPlan,
	type LocalImage,
	type MapRole,
} from '@portfolio/project-model/materials';
import type {
	FinishSamplingPlanEntry as DescriptorPlanEntry,
	StandardFinishPlan,
} from '$lib/render/resources/material-descriptor';
import type { SceneFinishViewSource } from '$lib/render/resources/scene-render-item';

type ImageRef = { readonly source: LocalImage; readonly hash?: string };

function imageIdentity(image: ImageRef): string {
	return 'textureId' in image.source
		? `texture:${image.source.textureId}`
		: `shipped:${image.source.shipped}`;
}

/** The view key: image identity plus the decode policy the role needs. */
export function viewKey(role: MapRole, image: ImageRef): string {
	return `${imageIdentity(image)}|${role === 'color' ? 'srgb' : 'raw'}`;
}

export function descriptorEntry(
	entry: ReturnType<typeof finishSamplingPlan>['entries'][number],
): DescriptorPlanEntry {
	return {
		role: entry.role,
		view: viewKey(entry.role, { hash: entry.hash, source: entry.source }),
		uvSet: entry.uvSet,
		origin: entry.origin,
		repeat: [entry.repeat[0], entry.repeat[1]],
		rotation: entry.rotation,
		offset: [entry.offset[0], entry.offset[1]],
		...(entry.convention === undefined ? {} : { convention: entry.convention }),
		...(entry.component === undefined ? {} : { component: entry.component }),
		...(entry.invert === undefined ? {} : { invert: entry.invert }),
	};
}

export type SampledFinish = {
	readonly finish: StandardFinishPlan | undefined;
	readonly views: SceneFinishViewSource[];
};

/**
 * The plan and view sources for one bound Finish, or an unbound result when a
 * required image has no URI. `carrierSurvives` is the treated-cutout case: only
 * the colour carrier is kept, and the plan says its RGB samples nothing.
 */
export function sampledFinish(input: {
	readonly bound: Parameters<typeof finishSamplingPlan>[0];
	readonly uris: ReadonlyMap<MapRole, string>;
	readonly inputs: {
		readonly occlusionStrength: number;
		readonly normalScale: number;
	};
	readonly carrierSurvives: boolean;
}): SampledFinish {
	const portable = finishSamplingPlan(input.bound);
	const kept = input.carrierSurvives
		? portable.entries.filter((entry) => entry.role === 'color')
		: portable.entries;
	const entries = kept.map(descriptorEntry);
	const unique = new Map<string, SceneFinishViewSource>();
	for (const entry of kept) {
		const uri = input.uris.get(entry.role);
		const key = viewKey(entry.role, { hash: entry.hash, source: entry.source });
		if (uri === undefined) return { finish: undefined, views: [] };
		if (!unique.has(key)) unique.set(key, { view: key, uri, role: entry.role, pin: entry.hash });
	}
	if (entries.length === 0) return { finish: undefined, views: [] };
	return {
		finish: {
			profile: portable.profile,
			entries,
			occlusionStrength: input.carrierSurvives ? 1 : input.inputs.occlusionStrength,
			normalScale: input.carrierSurvives ? 1 : input.inputs.normalScale,
			// A treated cutout keeps the carrier as a silhouette only: its alpha
			// still decides the drawn, depth and shadow coverage, while its
			// decorative RGB never tints the Flat/Clay colour.
			...(input.carrierSurvives ? { carrierAlphaOnly: true as const } : {}),
		},
		views: [...unique.values()],
	};
}
