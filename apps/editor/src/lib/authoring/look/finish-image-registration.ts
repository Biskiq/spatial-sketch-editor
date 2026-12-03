import { collectEnvelopeImageRequirements } from '@portfolio/project-model/project-images';
import { nextFinishName } from '@portfolio/project-model/scene-planning';
import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
import type { SceneEntity } from '@portfolio/project-model/scene';
import { stageEnvelope, type StageAdapterServices } from '../stage/stage-adapter-host';
import { readArtworkForFinish, type ImportedProjectImage } from '../artwork/project-artwork';
import { captureImageWrite, imageWriteIsCurrent } from './finish-image-write';
import { finishImagePin, type FinishImageOutcome } from './finish-image.svelte';
import {
	newId,
	type FinishAcceptInput,
	type FinishAcceptOutcome,
	type FinishAuthoringHost,
	type ImageWriteContext,
} from './finish-authoring-contract';

export function createImageFinishRegistration({
	servicesNow,
	accept,
	activate,
	noteUsed,
	host,
	isBusy,
	setBusy,
}: {
	servicesNow: () => StageAdapterServices | null;
	accept(input: FinishAcceptInput, context: ImageWriteContext): Promise<FinishAcceptOutcome>;
	activate(key: string): void;
	noteUsed(key: string): void;
	host: Pick<FinishAuthoringHost, 'api' | 'projectId' | 'onNotice' | 'armPaint'>;
	isBusy(): boolean;
	setBusy(value: boolean): void;
}) {
	async function registerImageFinish(
		image: ImportedProjectImage,
		warning: string | null,
		label: string,
		context: ImageWriteContext,
		selected: SceneEntity | null,
	): Promise<FinishImageOutcome> {
		if (!imageWriteIsCurrent(servicesNow, context)) return { kind: 'no-op' };
		const current = context.services.stage.snapshot().domain.scene;
		const entityIds = selected === null ? [] : [selected.id];
		const finishId = crypto.randomUUID();
		const name = nextFinishName(label, current.materials).slice(0, 120);
		const outcome = await accept(
			{
				kind: 'scene-finish-from-image',
				payload: {
					name,
					texture: { assetId: image.assetId, pin: finishImagePin(image) },
					entityIds,
				},
				entityIds,
				allocatedIds: [newId('scene-finish', finishId)],
			},
			context,
		);
		if (outcome.kind === 'accepted') {
			activate(`project:${finishId}`);
			if (entityIds.length > 0) noteUsed(`project:${finishId}`);
			if (warning !== null) host.onNotice(warning);
			if (entityIds.length === 0) host.armPaint({ kind: 'paint' });
			return { kind: 'accepted' };
		}
		if (outcome.kind === 'refused') {
			return { kind: 'refused', message: outcome.message ?? 'The image could not be saved.' };
		}
		return { kind: 'no-op' };
	}

	async function useArtworkAsFinish(entry: ArtworkLibraryEntry): Promise<void> {
		const context = captureImageWrite(servicesNow());
		const api = host.api?.();
		const projectId = host.projectId?.();
		if (context === null || !api || !projectId) {
			host.onNotice('Artwork storage is unavailable.');
			return;
		}
		const envelope = stageEnvelope(context.services.stage.snapshot());
		if (envelope === null || isBusy()) return;
		const requirement = collectEnvelopeImageRequirements(
			envelope,
			'private-load',
		).requirements.find((item) => item.assetId === entry.assetId);
		if (requirement?.artwork == null) return;
		setBusy(true);
		try {
			const image = await readArtworkForFinish(
				api,
				projectId,
				entry,
				new AbortController().signal,
				requirement.expectedPin,
			);
			const outcome = await registerImageFinish(image, null, entry.name, context, null);
			if (outcome.kind === 'refused') host.onNotice(outcome.message);
		} catch (error) {
			if (imageWriteIsCurrent(servicesNow, context))
				host.onNotice(error instanceof Error ? error.message : 'Artwork image could not be read.');
		} finally {
			setBusy(false);
		}
	}

	return { registerImageFinish, useArtworkAsFinish };
}
