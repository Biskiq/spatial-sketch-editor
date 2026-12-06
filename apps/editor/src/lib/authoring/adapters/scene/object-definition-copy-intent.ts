/**
 * The one `place-object-definition-copy` intent.
 *
 * The Place session and the datum intake both build exactly this payload, so a
 * pointer release and an Open editable copy cannot disagree about the item,
 * contact, remap or support choice. The caller captures every identity: this
 * module never derives a part id from a name, an index or another copy.
 */
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import type { ObjectDefinitionLibraryPayload } from '@portfolio/project-model/library';
import type {
	ObjectComponentRemap,
	ObjectIdRemap,
	SceneSupportChoice,
} from '@portfolio/project-model/scene-planning';
import { PLACE_OBJECT_DEFINITION_COPY } from '@portfolio/project-model/scene-planning';

export type ObjectDefinitionCopyIntentInput = {
	readonly expectedRevision: AuthoringIntent['expectedRevision'];
	readonly item: ObjectDefinitionLibraryPayload;
	readonly name: string;
	readonly worldXZ: readonly [number, number];
	readonly yaw: number;
	readonly contactMinY: number;
	readonly componentRemap: readonly ObjectComponentRemap[];
	readonly parameterRemap?: readonly ObjectIdRemap[];
	readonly bindingRemap?: readonly ObjectIdRemap[];
	readonly repeatRemap?: readonly ObjectIdRemap[];
	readonly supportChoice?: SceneSupportChoice;
	readonly entityId: string;
	readonly definitionId: string;
	readonly revisionId: string;
	readonly operationId: string;
};

export function objectDefinitionCopyIntent(
	input: ObjectDefinitionCopyIntentInput,
): AuthoringIntent {
	return {
		version: 1,
		kind: PLACE_OBJECT_DEFINITION_COPY,
		operationId: input.operationId,
		expectedRevision: input.expectedRevision,
		targets: [],
		payload: {
			kind: PLACE_OBJECT_DEFINITION_COPY,
			item: input.item,
			name: input.name,
			worldXZ: [input.worldXZ[0], input.worldXZ[1]],
			yaw: input.yaw,
			contactMinY: input.contactMinY,
			componentRemap: input.componentRemap.map((pair) => ({
				from: pair.from,
				to: pair.to,
			})),
			...(input.parameterRemap !== undefined && input.parameterRemap.length > 0
				? { parameterRemap: input.parameterRemap.map((pair) => ({ from: pair.from, to: pair.to })) }
				: {}),
			...(input.bindingRemap !== undefined && input.bindingRemap.length > 0
				? { bindingRemap: input.bindingRemap.map((pair) => ({ from: pair.from, to: pair.to })) }
				: {}),
			...(input.repeatRemap !== undefined && input.repeatRemap.length > 0
				? { repeatRemap: input.repeatRemap.map((pair) => ({ from: pair.from, to: pair.to })) }
				: {}),
			...(input.supportChoice === undefined ? {} : { supportChoice: input.supportChoice }),
		},
		capturedInputs: [],
		allocatedIds: [
			{ kind: 'scene-entity', id: input.entityId },
			{ kind: 'object-definition', id: input.definitionId },
			{ kind: 'object-definition-revision', id: input.revisionId },
		],
	};
}
