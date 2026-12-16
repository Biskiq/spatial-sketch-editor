// Static PR plate. Use the same sky, paths and marks as the interactive study.
import { OrthographicCamera, Vector3 } from 'three';
import { initial, read } from './sky';
import { compass, directions } from './marks';

const sky = read(initial());
const views = Array.from(directions(sky).matchAll(/<svg [^>]*>(.*?)<\/svg><h3>(.*?)<\/h3>/gs),
	([, marks, title]) => ({ marks, title }));
const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
camera.position.setFromSphericalCoords(60, Math.PI / 2 - 0.46, 0.52 + Math.PI);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld();
const x = 150, y = 134, R = 112;
function at(v, m = 1) {
	const point = new Vector3(...v).multiplyScalar(m * R).project(camera);
	return [x + point.x, y - point.y];
}
views.push({ marks: compass(sky, { x, y, R, at }), title: 'Ground instrument' });
const figures = views.map(({ marks, title }, i) =>
	`<g transform="translate(${i * 300 + 16} 78)">${marks}
	<text x="150" y="230" text-anchor="middle" fill="#1d3b2a" font-size="19" font-weight="600">${title}</text></g>`
).join('\n');
const plate = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1232 344" font-family="Helvetica Neue,Arial,sans-serif">
<title>Observatory · Three Card studies and the ground instrument</title>
<rect width="1232" height="344" fill="#f4f1e7"/>
<rect width="1232" height="55" fill="#162e22"/>
<text x="30" y="36" font-family="Georgia,serif" font-size="26" fill="#fff7df">Biskiq · Observatory</text>
<text x="1202" y="35" font-size="17" text-anchor="end" fill="#dbe4d1">Toronto · 19 September 2026 · 16:40</text>
${figures}
</svg>`;
console.log(plate.replace(/-?\d+\.\d+(?:e[+-]?\d+)?/gi, n => String(+Number(n).toFixed(3)))
	.replaceAll('><', '>\n<'));
