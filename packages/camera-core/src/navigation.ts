import type { CameraGraphConnection, CameraGraphNode } from './scene-types';

/**
 * The structural navigation graph camera-core reads.
 * Durable Scene and runtime model types live in @portfolio/project-model. This
 * package keeps its own minimal structural shape so the dependency stays
 * one-way: camera-core never imports project-model.
 */
export type CameraGraph = {
	navigationNodes: readonly CameraGraphNode[];
	connections: readonly CameraGraphConnection[];
	nodeById: ReadonlyMap<string, CameraGraphNode>;
};

export function getNode(id: string, graph: CameraGraph): CameraGraphNode {
	const node = graph.nodeById.get(id);
	if (!node) throw new Error(`Unknown navigation node: ${id}`);
	return node;
}
