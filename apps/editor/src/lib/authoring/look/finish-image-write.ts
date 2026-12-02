/**
 * The upload guards for Finish image writes: an image completes only on the
 * Stage and revision where it began, so a replacement source is never written
 * by bytes captured from the old one.
 */
import type { AcceptedRevision } from '@portfolio/project-model/references';
import type { StageAdapterServices } from '../stage/stage-adapter-host';
import type { ImageWriteContext } from './finish-authoring-contract';

export function captureImageWrite(services: StageAdapterServices | null): ImageWriteContext | null {
	if (services === null) return null;
	return { services, acceptedRevision: services.stage.snapshot().acceptedRevision };
}

function sameAcceptedRevision(left: AcceptedRevision, right: AcceptedRevision): boolean {
	return left.projectId === right.projectId && left.revisionId === right.revisionId;
}

export function imageWriteIsCurrent(
	servicesNow: () => StageAdapterServices | null,
	context: ImageWriteContext,
): boolean {
	if (servicesNow() !== context.services) return false;
	return sameAcceptedRevision(
		context.services.stage.snapshot().acceptedRevision,
		context.acceptedRevision,
	);
}
