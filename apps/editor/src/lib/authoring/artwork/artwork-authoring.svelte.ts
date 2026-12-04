import { defaultArtworkWidth, type ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
import type { SceneArtworkEntity } from '@portfolio/project-model/scene';
import {
	ARTWORK_DUPLICATE,
	ARTWORK_IMPORT,
	ARTWORK_PLACE,
	ARTWORK_REPLACE,
} from '@portfolio/project-model/scene-planning';
import type { ProjectApi } from '$lib/platform/project-persistence';
import {
	stageScene,
	type StageAdapterServices,
	type StageCardActionOutcome,
} from '$lib/authoring/stage/stage-adapter-host';
import type { LookCardStratum } from '../look/look-authoring.svelte';
import { sceneMemberEraseNotice } from '../scene/selection-target';
import ArtworkCard from './ArtworkCard.svelte';
import { artworkCommand } from './artwork-command';
import { artworkHangingGuides, snapArtworkHeight } from './artwork-hanging';
import type { ArtworkPose } from './artwork-placement';
import { importArtworkFile, readVerifiedArtwork } from './project-artwork';

function pickArtworkFile(): Promise<File | null> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = 'image/png,image/jpeg,image/webp';
		input.style.setProperty('position', 'fixed');
		input.style.setProperty('left', '-1000px');
		input.style.setProperty('opacity', '0');
		input.style.setProperty('pointer-events', 'none');
		document.body.append(input);
		let settled = false;
		let timer: number | undefined;
		const finish = (file: File | null) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) window.clearTimeout(timer);
			input.remove();
			resolve(file);
		};
		input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true });
		input.addEventListener('cancel', () => finish(null), { once: true });
		timer = window.setTimeout(() => finish(null), 60_000);
		input.click();
	});
}

export function createArtworkAuthoring(host: {
	api: ProjectApi | null;
	services: () => StageAdapterServices | null;
	canEdit: () => boolean;
	isSaved: () => boolean;
	baseY: (entity: SceneArtworkEntity) => number;
	notice: (message: string) => void;
	/** The route's recorded terminal alpha-picking failure for one source. */
	pickingUnavailable?: (assetId: string) => boolean;
	/** Retry that source through the route's Artwork image lease recovery. */
	retryPicking?: (assetId: string) => void;
	select: (services: StageAdapterServices, id: string) => void;
}) {
	let armed = $state.raw<ArtworkLibraryEntry | null>(null);
	let ghost = $state.raw<SceneArtworkEntity | null>(null);
	let ghostBaseY = $state(0);
	let trimPreview = $state.raw<SceneArtworkEntity | null>(null);
	let importing = $state(false);
	let replacing = $state(false);
	let placing = $state(false);
	let refusal = $state<{ readonly message: string; readonly until: number } | null>(null);
	let refusalTimer: ReturnType<typeof setTimeout> | null = null;
	let request: AbortController | null = null;

	function clearRefusal() {
		if (refusalTimer !== null) clearTimeout(refusalTimer);
		refusalTimer = null;
		refusal = null;
	}
	function noteRefusal(message: string) {
		clearRefusal();
		const until = Date.now() + 4_000;
		refusal = { message, until };
		refusalTimer = setTimeout(() => {
			if (refusal?.until !== until) return;
			refusal = null;
			refusalTimer = null;
		}, 4_000);
	}
	function cancel() {
		armed = null;
		ghost = null;
		clearRefusal();
		request?.abort();
		request = null;
		importing = false;
		replacing = false;
	}
	function arm(entry: ArtworkLibraryEntry) {
		if (!host.canEdit()) return;
		armed = entry;
		ghost = null;
		clearRefusal();
		host.notice(`Place ${entry.name} on the Stage. Esc cancels.`);
	}
	async function importFiles(files: File[]) {
		const services = host.services();
		if (importing || replacing || !host.canEdit() || services === null || files.length === 0)
			return;
		if (!host.api || !host.isSaved()) {
			host.notice('Save this project to the cloud before importing Artwork.');
			return;
		}
		const abort = new AbortController();
		request = abort;
		importing = true;
		const accepted = services.stage.snapshot().acceptedRevision;
		const entries = new Map<string, ArtworkLibraryEntry>();
		const errors: string[] = [];
		try {
			for (const file of files) {
				try {
					const entry = await importArtworkFile(host.api, accepted.projectId, file, abort.signal);
					if (!entries.has(entry.assetId)) entries.set(entry.assetId, entry);
				} catch (error) {
					if (abort.signal.aborted) return;
					errors.push(`${file.name}: ${error instanceof Error ? error.message : 'Import failed.'}`);
				}
			}
			if (abort.signal.aborted || host.services() !== services || !host.canEdit()) return;
			const shelf = stageScene(services.stage.snapshot()).artworkLibrary ?? [];
			const newEntries = [...entries.values()].filter(
				(entry) => !shelf.some((prior) => prior.assetId === entry.assetId),
			);
			if (newEntries.length) {
				const result = await artworkCommand(
					services,
					ARTWORK_IMPORT,
					{ entries: newEntries },
					{ expectedRevision: accepted },
				);
				if (abort.signal.aborted || host.services() !== services) return;
				if (result.kind === 'refused') {
					host.notice(`${result.message} Retry the import to reuse completed uploads.`);
					return;
				}
			}
			const first = entries.values().next().value;
			if (first) arm(first);
			if (errors.length)
				host.notice(
					errors.join(' · ') +
						(first ? ' Click the Stage to place the first successful import.' : ''),
				);
		} finally {
			if (request === abort) {
				request = null;
				importing = false;
			}
		}
	}
	function ghostFor(entry: ArtworkLibraryEntry, pose: ArtworkPose): SceneArtworkEntity {
		const { assetId, pixelWidth, pixelHeight, name } = entry;
		return {
			kind: 'artwork',
			id: 'artwork-placement-ghost',
			name,
			position: pose.position,
			rotation: pose.rotation,
			widthMeters: defaultArtworkWidth(entry),
			source: { kind: 'image', assetId, pixelWidth, pixelHeight },
		};
	}
	function snapped(
		services: StageAdapterServices,
		candidate: SceneArtworkEntity,
		baseY: number,
	): SceneArtworkEntity {
		const snapshot = services.stage.snapshot();
		const guides = artworkHangingGuides(stageScene(snapshot), candidate, baseY);
		const snap = snapArtworkHeight(candidate.position, guides);
		return snap.guideId === null ? candidate : { ...candidate, position: snap.position };
	}
	function move(pose: ArtworkPose | null) {
		if (placing) return;
		clearRefusal();
		const services = host.services();
		if (!armed || !pose || !services) {
			ghost = null;
			return;
		}
		const candidate = ghostFor(armed, pose);
		ghostBaseY = pose.baseY ?? host.baseY(candidate);
		ghost = snapped(services, candidate, ghostBaseY);
	}
	async function place(pose: ArtworkPose | null) {
		const services = host.services();
		if (placing || !armed || !services || !host.canEdit()) return;
		if (!pose) {
			ghost = null;
			noteRefusal('No placement is available at that point.');
			host.notice('');
			return;
		}
		const entry = armed;
		const initial = ghostFor(entry, pose);
		ghostBaseY = pose.baseY ?? host.baseY(initial);
		const candidate = snapped(services, initial, ghostBaseY);
		// Hold the exact pose the creator saw, under Placing…, until the one
		// acceptance settles. A refusal keeps it in refusal ink instead of
		// clearing the ghost before the message is read.
		ghost = candidate;
		placing = true;
		clearRefusal();
		try {
			const id = crypto.randomUUID();
			const result = await artworkCommand(
				services,
				ARTWORK_PLACE,
				{ assetId: entry.assetId, position: candidate.position, rotation: candidate.rotation },
				{ create: id },
			);
			if (host.services() !== services) return;
			if (result.kind === 'refused') {
				noteRefusal(result.message);
				host.notice('');
				return;
			}
			if (armed === entry) cancel();
			host.select(services, id);
			host.notice('');
		} catch (error) {
			noteRefusal(error instanceof Error ? error.message : 'The Artwork could not be placed.');
			host.notice('');
		} finally {
			placing = false;
		}
	}
	async function replaceFile(
		entity: SceneArtworkEntity,
		file: File,
	): Promise<StageCardActionOutcome> {
		const services = host.services();
		const api = host.api;
		if (replacing || importing || !host.canEdit() || services === null) return { kind: 'no-op' };
		if (!api || !host.isSaved()) {
			return {
				kind: 'refused',
				message: 'Save this project to the cloud before replacing Artwork.',
			};
		}
		const abort = new AbortController();
		request = abort;
		replacing = true;
		const accepted = services.stage.snapshot().acceptedRevision;
		try {
			const entry = await importArtworkFile(api, accepted.projectId, file, abort.signal);
			if (abort.signal.aborted || host.services() !== services) return { kind: 'no-op' };
			const result = await artworkCommand(
				services,
				ARTWORK_REPLACE,
				{ entry },
				{ target: entity.id, expectedRevision: accepted },
			);
			if (abort.signal.aborted || host.services() !== services) return { kind: 'no-op' };
			if (result.kind === 'refused') return { kind: 'refused', message: result.message };
			const current = stageScene(services.stage.snapshot()).entities.find(
				(item) => item.id === entity.id,
			);
			if (
				current?.kind === 'artwork' &&
				Math.abs(current.widthMeters - entity.widthMeters) > 1e-9
			) {
				host.notice('Image replaced. Width adjusted to keep the new aspect.');
			}
			return { kind: 'accepted' };
		} catch (error) {
			if (abort.signal.aborted) return { kind: 'no-op' };
			return {
				kind: 'refused',
				message: error instanceof Error ? error.message : 'Image replacement failed.',
			};
		} finally {
			if (request === abort) {
				request = null;
				replacing = false;
			}
		}
	}
	function card(entity: SceneArtworkEntity | null): LookCardStratum | null {
		const services = host.services();
		if (!entity || !services) return null;
		const pickingUnavailable = host.pickingUnavailable?.(entity.source.assetId) ?? false;
		const cardServices = {
			...services,
			artworkBaseY: host.baseY,
			artworkPickingUnavailable: (assetId: string) => host.pickingUnavailable?.(assetId) ?? false,
			artworkReadSource: (image: SceneArtworkEntity['source'], signal: AbortSignal) => {
				if (host.api === null) return Promise.reject(new Error('Artwork storage is unavailable.'));
				return readVerifiedArtwork(
					host.api,
					services.stage.snapshot().acceptedRevision.projectId,
					image,
					signal,
				);
			},
			artworkTrimPreview: (candidate: SceneArtworkEntity | null) => {
				trimPreview = candidate;
			},
		};
		return {
			facts: [
				{ label: 'Source', value: `${entity.source.pixelWidth} × ${entity.source.pixelHeight} px` },
			],
			writer: {
				adapterId: 'scene',
				summary: 'Artwork dimensions, pose and frame',
				fieldIds: ['position', 'elevation', 'yaw', 'frame'],
				view: { component: ArtworkCard, services: cardServices },
			},
			actions: [
				...(pickingUnavailable && host.retryPicking !== undefined
					? [
							{
								adapterId: 'scene',
								id: 'artwork-retry-picking',
								label: 'Retry image',
								async run() {
									host.retryPicking?.(entity.source.assetId);
									return { kind: 'no-op' as const };
								},
							},
						]
					: []),
				{
					adapterId: 'scene',
					id: 'artwork-replace',
					label: entity.trim ? 'Replace image and reset crop' : 'Replace image',
					async run() {
						const file = await pickArtworkFile();
						if (file === null) return { kind: 'no-op' };
						return replaceFile(entity, file);
					},
				},
				{
					adapterId: 'scene',
					id: 'artwork-duplicate',
					label: 'Duplicate',
					group: 'secondary',
					async run() {
						const id = crypto.randomUUID();
						const result = await artworkCommand(
							services,
							ARTWORK_DUPLICATE,
							{},
							{ target: entity.id, create: id },
						);
						if (result.kind === 'refused') return { kind: 'refused', message: result.message };
						host.select(services, id);
						return { kind: 'accepted' };
					},
				},
				{
					adapterId: 'scene',
					id: 'artwork-delete',
					label: 'Delete Artwork',
					destructive: true,
					detail: `Remove ${entity.name} from the Stage.${sceneMemberEraseNotice(stageScene(services.stage.snapshot()), entity.id)} The image stays in This project.`,
					async run() {
						const result = await artworkCommand(
							services,
							'delete-one',
							{ entityId: entity.id },
							{ target: entity.id },
						);
						return result.kind === 'refused'
							? { kind: 'refused', message: result.message }
							: { kind: 'accepted' };
					},
				},
			],
		};
	}

	return {
		get armed() {
			return armed;
		},
		get trimPreview() {
			return trimPreview;
		},
		get ghostBaseY() {
			return ghostBaseY;
		},
		get ghost() {
			return ghost;
		},
		get importing() {
			return importing;
		},
		get replacing() {
			return replacing;
		},
		get placing() {
			return placing;
		},
		/** The Stage chip for the armed Artwork placement lifecycle. */
		get placementPrompt(): { readonly text: string; readonly refused: boolean } | null {
			if (armed === null) return null;
			if (placing) return { text: 'Placing…', refused: false };
			if (refusal !== null) return { text: refusal.message, refused: true };
			if (ghost !== null) return { text: 'Click to place · Esc cancels', refused: false };
			return { text: 'Point at a wall', refused: false };
		},
		cancel,
		arm,
		importFiles,
		move,
		place,
		replaceFile,
		card,
	};
}
