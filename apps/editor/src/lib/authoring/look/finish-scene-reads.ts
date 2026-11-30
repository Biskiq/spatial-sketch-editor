/**
 * The Scene reads the Finish surface shares.
 *
 * Label, definition, texture, colour and palette lookups and the entity view
 * all read the live accepted snapshot; none of them writes, caches or holds
 * state. Keeping them together lets the authoring service own intent and the
 * readings own projection.
 */
import type { SceneEntity, SceneMaterialInstance } from '@portfolio/project-model/scene';
import type { StageAdapterServices } from '../stage/stage-adapter-host';
import type { FinishAuthoringHost, FinishEntityView } from './finish-authoring-contract';
import type { PaintColour } from './paint-pick';
import {
	colourKeyResolves,
	finishColour,
	finishDefinition,
	finishKeyResolves as finishKeyPresent,
	finishLabel,
	finishTextureId,
	paintColourLabel,
	readFinishEntity,
	readFinishPalette,
} from './finish-readings';

type SceneNow = ReturnType<StageAdapterServices['stage']['snapshot']>['domain']['scene'];

export function createFinishSceneReads(input: {
	readonly scene: () => SceneNow | null;
	readonly services: () => StageAdapterServices | null;
	readonly host: FinishAuthoringHost;
}) {
	const labelOfKey = (key: string) => finishLabel(input.scene(), key);
	const definitionOf = (instance: SceneMaterialInstance | undefined) =>
		finishDefinition(input.scene(), instance);
	const textureIdFor = (
		instance: SceneMaterialInstance | undefined,
		role: Parameters<typeof finishTextureId>[2],
	) => finishTextureId(input.scene(), instance, role);
	const colorOfKey = (key: string) => finishColour(input.scene(), key);
	const paletteView = () => readFinishPalette(input.scene());
	const colourLabel = (colour: PaintColour) => paintColourLabel(input.scene(), colour);
	const finishKeyResolves = (key: string) => finishKeyPresent(input.scene(), key);
	const colourKeyResolvesHere = (key: string) => colourKeyResolves(input.scene(), key);

	function entityOf(entityId: string | null): SceneEntity | null {
		if (entityId === null) return null;
		return input.scene()?.entities.find((entity) => entity.id === entityId) ?? null;
	}

	function paintabilityNotice(entity: SceneEntity | null): string {
		if (entity === null) return 'Select a Scene object first.';
		if (entity.kind === 'light') return 'Lights have no Finish.';
		if (entity.kind === 'artwork') return 'Artwork is not painted.';
		return 'That subject cannot be painted.';
	}

	function viewFor(entityId: string): FinishEntityView | null {
		const snapshot = input.services()?.stage.snapshot();
		return snapshot === undefined ? null : readFinishEntity(snapshot, entityId, input.host);
	}

	return {
		labelOfKey,
		definitionOf,
		textureIdFor,
		colorOfKey,
		paletteView,
		colourLabel,
		finishKeyResolves,
		colourKeyResolves: colourKeyResolvesHere,
		entityOf,
		paintabilityNotice,
		viewFor,
	};
}
