#!/usr/bin/env node
/**
 * One-off format-12 → format-14 Layout fixture lift (T1 ML1/ML10).
 *
 * Usage: node tools/migrations/lift-layout-12-to-14.mjs <layout.json> [...]
 *
 * The transform is the format's own definition and nothing else:
 *  - the single authored `floor` becomes the first and only `levels` entry;
 *  - every Wall, Region and Object names that Level as its `levelId`;
 *  - an Object's authored `position[1]` becomes floor-local, so the world
 *    position is unchanged (`worldY = level.elevation + position[1]`);
 *  - `formatVersion` becomes 14 and the required `voids` array is empty.
 *
 * A Region's elevation was already floor-relative, so it is not rewritten.
 * There is no format-12 reader: this script exists so the corpus could be
 * lifted once, at the format cutover.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) {
	console.error('usage: node tools/migrations/lift-layout-12-to-14.mjs <layout.json> [...]');
	process.exit(2);
}

for (const file of files) {
	const document = JSON.parse(readFileSync(file, 'utf8'));
	if (document.formatVersion !== 12) {
		throw new Error(`${file}: expected formatVersion 12, got ${String(document.formatVersion)}`);
	}
	if (!document.floor || typeof document.floor !== 'object') {
		throw new Error(`${file}: format 12 has no floor`);
	}
	const floor = document.floor;
	const levelId = floor.id;
	const elevation = floor.elevation;
	if (typeof levelId !== 'string' || !Number.isFinite(elevation)) {
		throw new Error(`${file}: floor needs a string id and a finite elevation`);
	}
	const lifted = {
		units: document.units,
		formatVersion: 14,
		levels: [floor],
		junctions: document.junctions,
		walls: document.walls.map((wall) => ({ ...wall, levelId })),
		rooms: document.rooms,
		openings: document.openings,
		objects: document.objects.map((object) => ({
			...object,
			levelId,
			position: [object.position[0], object.position[1] - elevation, object.position[2]],
		})),
		regions: document.regions.map((region) => ({ ...region, levelId })),
		voids: [],
		...(document.identity === undefined ? {} : { identity: document.identity }),
	};
	writeFileSync(file, `${JSON.stringify(lifted, null, 2)}\n`);
	console.log(`lifted ${file}`);
}
