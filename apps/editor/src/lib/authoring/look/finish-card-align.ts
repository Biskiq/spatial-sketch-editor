/**
 * The Finish Card's assignment-local Align actions, kept out of the Card
 * composition root. One preview is render-only; one commit is one Scene
 * operation and one Undo.
 */
import {
	surfaceFinishFor,
	type FinishInstancePreview,
} from '@portfolio/project-model/scene-planning';
import type { SceneSurfaceAlignment } from '@portfolio/project-model/scene';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import { layoutSurfaceTarget } from './colour-coat-port';
import type { FinishCardHost, FinishCardTarget, Inspected } from './finish-card-contract';

type Inspection = Inspected | { kind: 'none' | 'model-own'; targetKey: string } | null;

export type FinishCardAlignPorts = {
	readonly services: FinishCardHost['services'];
	readonly inspect: (target: FinishCardTarget) => Inspection;
	readonly setPreview: (preview: FinishInstancePreview | null) => void;
	readonly setBusy: (busy: boolean) => void;
	readonly setRefusal: (
		refusal: { readonly targetKey: string; readonly message: string } | null,
	) => void;
	readonly onAccepted?: FinishCardHost['onAccepted'];
};

export function createFinishCardAlign(ports: FinishCardAlignPorts) {
	/** The accepted local Align on a surface, or null when it is identity. */
	function alignmentOf(target: FinishCardTarget): SceneSurfaceAlignment | null {
		if (target.kind !== 'surface') return null;
		const shot = ports.services()?.stage.snapshot();
		if (shot === undefined) return null;
		return surfaceFinishFor(shot.domain.scene, target.surface)?.alignment ?? null;
	}

	/** Preview one local Align without touching the Finish or the accepted Scene. */
	function previewAlignment(target: FinishCardTarget, alignment: SceneSurfaceAlignment): void {
		if (target.kind !== 'surface') return;
		const inspected = ports.inspect(target);
		if (inspected === null || !('ref' in inspected)) return;
		ports.setPreview({
			users: [],
			instance: (inspected as Inspected).instance,
			alignment: { surface: target.surface, alignment },
		});
	}

	/** One assignment-local Align commit: one Scene operation, one Undo. */
	async function alignSurface(
		target: FinishCardTarget,
		alignment: SceneSurfaceAlignment | null,
	): Promise<boolean> {
		if (target.kind !== 'surface') return false;
		const services = ports.services();
		const shot = services?.stage.snapshot();
		const inspected = ports.inspect(target);
		if (services === null || services === undefined || shot === undefined) return false;
		if (inspected === null || !('ref' in inspected)) return false;
		const found = inspected as Inspected;
		ports.setPreview(null);
		ports.setBusy(true);
		try {
			const intent: AuthoringIntent = {
				version: 1,
				kind: 'scene-surface-align',
				operationId: crypto.randomUUID(),
				expectedRevision: shot.acceptedRevision,
				targets: [layoutSurfaceTarget(shot, target.surface)],
				payload: {
					surface: target.surface,
					finish: found.ref,
					alignment:
						alignment === null
							? null
							: {
									scale: alignment.scale,
									angle: alignment.angle,
									offsetMeters: [alignment.offsetMeters[0], alignment.offsetMeters[1]],
								},
				},
				// Align edits one existing assignment: no input is captured and no
				// identity is allocated, but the deterministic intent still declares both.
				capturedInputs: [],
				allocatedIds: [],
			};
			const outcome = await services.authoring.accept(intent);
			if (outcome.kind === 'installed') {
				ports.setRefusal(null);
				ports.onAccepted?.(found.finishKey);
				return true;
			}
			if (outcome.kind === 'refused') {
				if (outcome.code === 'no-change' || outcome.reason === 'no-change') return false;
				ports.setRefusal({
					targetKey: found.targetKey,
					message: outcome.message ?? 'That Align change could not be made.',
				});
			}
			return false;
		} finally {
			ports.setBusy(false);
		}
	}

	return { alignmentOf, previewAlignment, alignSurface };
}
