// Static PR plate. Use the same sky, paths and marks as the interactive study.
import { OrthographicCamera, Vector3 } from "three";
import { manual, northMap, atmosphere, values } from "./instruments";
import { gallery } from "./sunlight";
import { read, point, make } from "./sky";
import { collection } from "./collection";
import { compass, dial } from "./marks";

const { presets } = collection();
const sky = read(presets[0].sky);
const views = [
	"19 Sep · Daylight",
	"19 Sep · Twilight",
	"26 Sep · Moonlight",
].map((title, i) => ({
	title,
	marks:
		'<g transform="translate(150 98) scale(.65)">' +
		dial(read(presets[i].sky), "plate" + i) +
		"</g>",
}));
const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
camera.position.setFromSphericalCoords(60, Math.PI / 2 - 0.46, 0.52 + Math.PI);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld();
const x = 150,
	y = 138,
	R = 112;
function at(v, m = 1) {
	const point = new Vector3(...v).multiplyScalar(m * R).project(camera);
	return [x + point.x, y - point.y];
}
views.push({
	marks: compass(sky, { x, y, R, at }),
	title: "Sky compass · 16:40",
});
const air = values(sky, {});
const secondary = [
	["Custom sunlight", manual(read(point(sky.s, 124, 34))), 212, 212, 195],
	[
		"Site north",
		northMap(read(make(sky.s, { site: { ...sky.s.site, northBearing: 32 } }))),
		212,
		212,
		195,
	],
	[
		"Weather &amp; air",
		atmosphere({ ...air, haze: 44, coverage: 54 }),
		294,
		92,
		278,
	],
	[
		"Find sunlight",
		gallery({ point: [3, 0, 0], opening: 1.5, shutter: false }, true),
		300,
		224,
		254,
	],
];
for (const [title, art, w, h, width] of secondary) {
	const height = (width * h) / w;
	const marks = art.replace(
		"<svg ",
		'<svg x="' +
			(150 - width / 2) +
			'" y="' +
			(98 - height / 2) +
			'" width="' +
			width +
			'" height="' +
			height +
			'" ',
	);
	views.push({ marks, title });
}
const figures = views
	.map(
		({ marks, title }, i) =>
			`<g transform="translate(${(i % 4) * 300 + 16} ${78 + Math.floor(i / 4) * 270})">${marks}
	<text x="150" y="230" text-anchor="middle" fill="#1d3b2a" font-size="19" font-weight="600">${title}</text></g>`,
	)
	.join("\n");
const plate = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1232 614" font-family="Helvetica Neue,Arial,sans-serif">
<title>Observatory · Horizon Clock and sky compass</title>
<rect width="1232" height="614" fill="#f4f1e7"/>
<rect width="1232" height="55" fill="#162e22"/>
<text x="30" y="36" font-family="Georgia,serif" font-size="26" fill="#fff7df">Biskiq · Observatory</text>
<text x="1202" y="35" font-size="17" text-anchor="end" fill="#dbe4d1">Toronto  ·  September 2026  ·  UTC−04:00</text>
${figures}
</svg>`;
console.log(
	plate
		.replace(/-?\d+\.\d+(?:e[+-]?\d+)?/gi, (n) => String(+Number(n).toFixed(3)))
		.replaceAll("><", ">\n<"),
);
