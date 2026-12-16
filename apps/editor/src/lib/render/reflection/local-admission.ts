import type { createWorldOpticalQueries } from '../optics/client';
import type { OpticalCoordinator } from '../optics/coordinator';
import type { LocalCapturePlan } from '../resources/local-reflection-capture';

/** Bind the incumbent optical coordinator to the current local-room admission. */
export function localReflectionAdmission(
	opticalQueries: ReturnType<typeof createWorldOpticalQueries>,
	opticalCoordinator: OpticalCoordinator,
	sources: { readonly interior: { readonly key: string } } | null,
	pendingPlan: LocalCapturePlan | null,
	selection: { readonly plan: { readonly contentKey: string } } | null,
) {
	const accepted = opticalQueries.epoch();
	const acceptedRevision = `${accepted.source}:${accepted.assets}:${accepted.acceptance}`;
	const dependencySignature = [
		accepted.project,
		acceptedRevision,
		sources?.interior.key ?? 'none',
		pendingPlan?.contentKey ?? selection?.plan.contentKey ?? 'none',
	].join('|');
	opticalCoordinator.bindAccepted({
		project: accepted.project,
		epoch: accepted,
		acceptedRevision,
	});
	opticalCoordinator.setDependency('local-reflection', dependencySignature);
	return {
		project: accepted.project,
		epoch: accepted,
		acceptedRevision,
		dependencySignature,
		deviceGeneration: opticalCoordinator.stats().deviceGeneration,
	};
}
