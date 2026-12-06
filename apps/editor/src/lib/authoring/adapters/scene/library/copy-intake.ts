import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import {
	describeCopyIntakeFailure,
	openObjectDefinitionCopyIntake,
} from './object-definition-intake';
import { takeFormCopyIntake } from './intake';
import type { ArmedFormCopy } from '../placement';

export interface CopyIntakeHost {
	readonly services: StageAdapterServices;
	readonly projectId: string;
	isCurrent(): boolean;
	armFormCopy(copy: ArmedFormCopy): boolean;
	setMessage(message: string): void;
	placeAtDatum(): Promise<void>;
}

/**
 * Consume the one journey-authored insert for this project. An assembly goes
 * through its datum planner only when the host is still current; a form is
 * read, evaluated and armed on Place. A stale destination or a cancelled task
 * writes nothing, and a failure is said here while the item stays saved.
 */
export async function consumeCopyIntake(host: CopyIntakeHost): Promise<void> {
	const intake = takeFormCopyIntake(host.projectId);
	if (intake === null) return;
	if (intake.kind === 'object-definition') {
		host.setMessage(
			await openObjectDefinitionCopyIntake(host.services, intake.itemId, host.isCurrent),
		);
		return;
	}
	try {
		const [{ createFormLibraryClient }, { projectApiOrigin }, { evaluateFormMesh }] =
			await Promise.all([
				import('./client'),
				import('$lib/platform/api-origin'),
				import('$lib/content/form-evaluation'),
			]);
		const client = createFormLibraryClient({ apiOrigin: projectApiOrigin() ?? '' });
		const listed = (await client.list()).find((item) => item.id === intake.itemId);
		if (listed === undefined) {
			host.setMessage('That saved object is no longer in My Objects.');
			return;
		}
		const { payload } = await client.read(listed);
		const contact = evaluateFormMesh(payload.form)?.contactMinY;
		if (contact === undefined) {
			host.setMessage('That saved object cannot be evaluated, so it cannot be placed.');
			return;
		}
		const armed: ArmedFormCopy = {
			itemId: listed.id,
			item: payload,
			contactMinY: contact,
			...(intake.entityId === undefined ? {} : { entityId: intake.entityId }),
		};
		if (!host.isCurrent() || !host.armFormCopy(armed)) {
			host.setMessage(
				'The Stage changed before the copy could be armed. Choose it again from My Objects.',
			);
			return;
		}
		if (intake.mode === 'datum') await host.placeAtDatum();
	} catch (cause) {
		host.setMessage(describeCopyIntakeFailure(cause));
	}
}
