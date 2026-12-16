// Small, original model built for the study. Merge the coloured facets once.
import * as T from "three";
export function garden(kind) {
	let seed = 4393;
	const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	const stone = "#efd2ad",
		cap = "#ffebc9",
		ochre = "#c58256",
		wood = "#673e2c",
		ink = "#183e3e",
		roof = "#30706c",
		gold = "#e4a24e",
		grass = "#97a356";
	let pos = [],
		norm = [],
		rgb = [],
		lit = [],
		bounds = [];
	function add(g, c, x, y, z, a = 0, b = 0, d = 0) {
		if (g.index) g = g.toNonIndexed();
		g.rotateX(b);
		g.rotateZ(d);
		g.rotateY(a);
		g.translate(x, y, z);
		g.computeVertexNormals();
		const col = new T.Color(c === "glass" ? "#294b4d" : c);
		const p = g.attributes.position.array;
		for (let i = 0; i < p.length; i += 3) {
			rgb.push(col.r, col.g, col.b);
			lit.push(c === "glass" ? 1 : 0);
		}
		pos.push(...p);
		norm.push(...g.attributes.normal.array);
		g.computeBoundingBox();
		// Split large circular foundations so their empty corners remain available.
		if (g.boundingBox.max.x - g.boundingBox.min.x > 7) {
			const bins = new Map();
			for (let i = 0; i < p.length; i += 9) {
				let tri = new T.Box3();
				for (let j = 0; j < 9; j += 3)
					tri.expandByPoint(new T.Vector3().fromArray(p, i + j));
				const key = Math.floor(Math.atan2(p[i + 3] - x, p[i + 5] - z) * 12);
				if (!bins.has(key)) bins.set(key, tri);
				else bins.get(key).union(tri);
			}
			bounds.push(...bins.values());
		} else bounds.push(g.boundingBox);
	}
	const box = (x, y, z, w, h, l, c, a = 0, b = 0, d = 0) =>
		add(new T.BoxGeometry(w, h, l), c, x, y, z, a, b, d);
	const cyl = (x, y, z, r, h, c, t = r, n = 32) =>
		add(new T.CylinderGeometry(t, r, h, n), c, x, y, z);
	const ring = (x, y, z, r, t, c) =>
		add(new T.TorusGeometry(r, t, 6, 48), c, x, y, z, 0, Math.PI / 2);
	const ball = (x, y, z, w, h, l, c, n = 0) =>
		add(
			new T.DodecahedronGeometry(1, n).scale(w, h, l),
			c,
			x,
			y,
			z,
			rand() * 6,
			rand() * 0.3,
		);
	function arch(x, y, z, w, h, dep, c, a = 0) {
		const s = new T.Shape(),
			r = w / 2;
		s.moveTo(-r, 0);
		s.lineTo(r, 0);
		s.lineTo(r, h - r);
		s.absarc(0, h - r, r, 0, Math.PI, false);
		s.lineTo(-r, 0);
		add(
			new T.ExtrudeGeometry(s, {
				steps: 1,
				depth: dep,
				bevelEnabled: false,
				curveSegments: 10,
			}),
			c,
			x,
			y,
			z,
			a,
		);
	}
	function opening(x, y, z, w, h, a = 0, door = false) {
		const pt = (r, k = 0) => [
			x + r * Math.sin(a) + k * Math.cos(a),
			z + r * Math.cos(a) - k * Math.sin(a),
		];
		for (let [d, ww, hh, c] of [
			[0, w + 0.23, h + 0.13, cap],
			[0.085, w + 0.07, h + 0.04, wood],
			[0.115, w, h, door ? "#9f532c" : "glass"],
		]) {
			const [u, v] = pt(d);
			arch(u, y, v, ww, hh, 0.052, c, a);
		}
		const bar = (k, j, b, l, c = wood) => {
			const [u, v] = pt(0.18, k);
			box(u, y + j, v, b, l, 0.05, c, a);
		};
		bar(0, -0.038, w + 0.32, 0.1, cap);
		bar(0, h - w / 2, w + 0.1, 0.06);
		bar(0, h / 2, 0.045, h);
		if (!door) {
			bar(0, (h - w / 2) * 0.55, w, 0.042);
			for (let k of [-1, 1])
				bar(k * w * 0.26, (h - w / 2) * 0.5, 0.027, h - w / 2);
		} else {
			for (let i = -3; i <= 3; i++)
				bar((i * w) / 8, (h - w / 2) * 0.5, 0.018, h - w / 2);
			bar(0, 0.74, 0.16, 0.08, gold);
		}
	}
	function dome(x, y, z, r) {
		cyl(x, y - 0.05, z, r, 0.32, ink);
		ring(x, y + 0.06, z, r, 0.038, gold);
		add(
			new T.SphereGeometry(r, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2).scale(
				1,
				0.94,
				1,
			),
			roof,
			x,
			y,
			z,
		);
		for (let i = 0; i < 20; i++) {
			const a = (i * Math.PI) / 10;
			const g = new T.TorusGeometry(r + 0.014, 0.023, 5, 24, Math.PI / 2).scale(
				1,
				0.94,
				1,
			);
			add(g, "#6b9a82", x, y, z, a);
		}
		for (let j of [0.27, 0.54, 0.79])
			ring(x, y + r * j * 0.94, z, r * Math.sqrt(1 - j * j), 0.015, "#1e5757");
		cyl(x, y + r * 0.935, z, r * 0.21, 0.1, ink);
		cyl(x, y + r * 0.989, z, r * 0.147, 0.14, gold, r * 0.115);
		cyl(x, y + r * 1.1, z, 0.048, 0.24, wood);
		ball(x, y + r * 1.19, z, 0.093, 0.093, 0.093, gold, 1);
		cyl(x, y + r * 1.29, z, 0.033, 0.28, gold, 0.001);
	}
	function tree(x, y, z, h, c = false) {
		cyl(x, y + 0.25 * h, z, h * 0.045, 0.5 * h, wood, 0.05, 8);
		const cols = c
			? ["#365b40", "#204a38", "#48744a"]
			: ["#858f37", "#a2a33e", "#6c873f", "#c2a746"];
		if (c) {
			for (let j = 0; j < 4; j++) {
				let t = h * (0.17 - j * 0.027);
				add(
					new T.ConeGeometry(t, h * 0.46, 9),
					cols[j % 3],
					x,
					y + h * (0.36 + j * 0.155),
					z,
					j,
				);
			}
		} else
			for (let j = 0; j < 23; j++) {
				let a = j * 2.4,
					t = h * (0.18 + rand() * 0.085),
					b = (j / 23) ** 0.5;
				ball(
					x + Math.sin(a) * h * b * 0.23,
					y + h * (0.9 - 0.32 * b * b + rand() * 0.08),
					z + Math.cos(a) * h * b * 0.23,
					t,
					t * 0.98,
					t,
					cols[Math.floor(rand() * 4)],
				);
			}
	}
	function plants(x, z, w, d, n) {
		for (let j = 0; j < n; j++) {
			let u = x + w * (rand() - 0.5),
				v = z + d * (rand() - 0.5),
				r = 0.11 + rand() * 0.23;
			ball(
				u,
				0.38 + r * 0.32,
				v,
				r,
				r * (0.6 + rand()),
				r,
				["#667f41", "#afb44b", "#426942", "#a75c37"][j % 4],
			);
			if (j % 3 === 0)
				for (let k = 0; k < 6; k++)
					ball(
						u + rand() * 0.32 - 0.16,
						0.39 + r * 1.25 + rand() * 0.13,
						v + rand() * 0.32 - 0.16,
						0.052,
						0.075,
						0.052,
						["#fa9858", "#fff1ad", "#f3c131"][j % 3],
					);
		}
	}
	function tower(x, z, y, r) {
		cyl(x, y + 1.87, z, r, 3.74, stone);
		for (let [h, t, m, c] of [
			[0.18, 0.36, 1.01, ochre],
			[0.39, 0.085, 1.035, cap],
			[2.71, 0.13, 1.06, ochre],
			[2.85, 0.12, 1.1, cap],
			[3.57, 0.14, 1.085, ochre],
			[3.7, 0.11, 1.13, cap],
			[3.8, 0.12, 1.1, ink],
		])
			cyl(x, y + h, z, r * m, t, c);
		for (let j = 0; j < 10; j++) {
			const a = (j * Math.PI) / 5;
			opening(
				x + Math.sin(a) * (r - 0.02),
				y + (j ? 0.84 : 0.01),
				z + Math.cos(a) * (r - 0.02),
				j ? 0.51 : 1,
				j ? 1.36 : 2.26,
				a,
				!j,
			);
			const u = a + 0.314;
			box(
				x + Math.sin(u) * r,
				y + 1.53,
				z + Math.cos(u) * r,
				0.12,
				2.17,
				0.09,
				cap,
				u,
			);
		}
		for (let j = 0; j < 24; j++) {
			const a = (j * Math.PI) / 12;
			box(
				x + Math.sin(a) * r,
				y + 3.26,
				z + Math.cos(a) * r,
				0.23,
				0.45,
				0.05,
				"glass",
				a,
			);
			box(
				x + Math.sin(a) * r * 1.06,
				y + 3.5,
				z + Math.cos(a) * r * 1.06,
				0.1,
				0.17,
				0.13,
				cap,
				a,
			);
		}
		dome(x, y + 4, z, r * 1.07);
	}
	function wing(x, z, y) {
		box(x, y + 1.23, z, 4.2, 2.46, 2.88, stone);
		for (let h of [0.16, 0.42, 2.31, 2.46])
			box(x, y + h, z, 4.32, 0.115, 3, h === 0.16 ? ochre : cap);
		for (let j = -1; j <= 1; j++)
			opening(x + 1.26 * j, y + 0.57, z + 1.44, 0.77, 1.47);
		for (let j of [-1, 1])
			opening(x + 2.1, y + 0.54, z + 0.68 * j, 0.78, 1.5, Math.PI / 2);
		for (let s of [-1, 1]) {
			box(x, y + 2.9, z + s * 0.88, 4.79, 0.18, 2.04, "#b65430", 0, s * 0.47);
			for (let j = -14; j <= 14; j++)
				box(
					x + j * 0.166,
					y + 3,
					z + s * 0.88,
					0.046,
					0.042,
					2.05,
					"#df7943",
					0,
					s * 0.47,
				);
			for (let j = 0; j < 10; j++)
				box(
					x,
					y + 3.45 - 0.09 * j,
					z + s * 0.18 * j,
					4.79,
					0.045,
					0.06,
					"#9d482f",
					0,
					s * 0.47,
				);
		}
		box(x, y + 3.44, z, 4.85, 0.15, 0.19, "#de7142");
		for (let s of [-1, 1])
			add(
				new T.CylinderGeometry(1.04, 1.04, 0.14, 3)
					.rotateZ(Math.PI / 2)
					.rotateX(Math.PI / 2)
					.scale(1, 1, 1.64),
				stone,
				x + s * 2.08,
				y + 2.74,
				z,
			);
		box(x + 1.43, y + 3.37, z - 0.37, 0.44, 1.39, 0.5, ochre);
		box(x + 1.43, y + 4.09, z - 0.37, 0.59, 0.14, 0.65, cap);
	}
	if (kind !== 3) {
		cyl(0, 0.035, 0, 5.64, 0.35, "#a48768", 5.71, 64);
		cyl(0, 0.225, 0, 5.74, 0.1, "#ebc297", 5.74, 64);
		cyl(0, 0.31, 0, 5.65, 0.08, grass, 5.65, 64);
		ring(0, 0.35, 0, 5.5, 0.06, "#c4bc76");
		cyl(0, 0.45, -0.42, 4.43, 0.24, ochre);
		cyl(0, 0.63, -0.42, 4.49, 0.14, cap);
		cyl(0, 0.72, -0.42, 4.35, 0.06, "#dcae79");
		for (let i = 0; i < 60; i++) {
			let a = (i * Math.PI) / 30;
			if (Math.abs(Math.sin(a) + 0.22) < 0.29 && Math.cos(a) > 0) continue;
			let x = Math.sin(a) * 4.39,
				z = Math.cos(a) * 4.39 - 0.42;
			box(x, 0.94, z, 0.433, 0.45, 0.25, stone, a);
			box(x, 1.2, z, 0.46, 0.085, 0.32, cap, a);
			if (i % 4 === 0) {
				box(x, 1.1, z, 0.32, 0.8, 0.36, ochre, a);
				box(x, 1.5, z, 0.41, 0.105, 0.42, cap, a);
			}
		}
		tower(-1.04, -0.59, 0.78, 1.72);
		wing(2, -0.96, 0.77);
		for (let j = 0; j < 13; j++)
			box(
				-1.04,
				0.77,
				1.22 + 0.249 * j,
				1.79,
				0.055,
				0.232,
				j % 2 ? cap : stone,
			);
		for (let j = 0; j < 5; j++)
			box(-1.04, 0.68 - 0.082 * j, 3.88 + j * 0.277, 2.26, 0.15, 0.32, cap);
		for (let x of [-2.23, 0.16]) {
			box(x, 0.93, 2.57, 0.2, 0.48, 2.6, ochre);
			box(x, 1.21, 2.57, 0.27, 0.12, 2.65, cap);
			for (let z of [1.47, 3.87]) {
				box(x, 1.3, z, 0.31, 1.13, 0.31, stone);
				box(x, 1.9, z, 0.39, 0.12, 0.39, ink);
				box(x, 2.15, z, 0.23, 0.45, 0.23, "glass");
				cyl(x, 2.46, z, 0.32, 0.22, ink, 0.02, 4);
			}
		}
		for (let [x, z, h, t] of [
			[-4, -2, 3.9, 1],
			[-3.7, 0.5, 3.1, 1],
			[-3.55, 2.1, 2.7, 0],
			[0.92, 2.68, 2.25, 1],
			[3.94, 1.68, 3.1, 1],
			[4.48, -1.4, 3.75, 0],
			[2.55, -3.62, 4.1, 1],
			[-2.56, -3.67, 4.5, 1],
			[-0.8, -4.3, 3.6, 0],
			[1.15, -4.65, 4.55, 1],
			[-4.86, -0.39, 2.1, 1],
		])
			tree(x, 0.58, z, h, t);
		for (let j = 0; j < 34; j++) {
			let a = j * 2.4;
			if (Math.abs(Math.sin(a) + 0.21) < 0.26 && Math.cos(a) > 0) continue;
			plants(4.85 * Math.sin(a), 4.85 * Math.cos(a), 0.77, 0.8, 9);
		}
		for (let i = 0; i < 3; i++) {
			let x = 1.95 + i * 0.62;
			box(x, 1.05, 1.17, 0.5, 0.6, 0.52, ochre);
			box(x, 1.36, 1.17, 0.59, 0.1, 0.6, stone);
			ball(x, 1.63, 1.17, 0.37, 0.4, 0.37, "#788c3f", 1);
		}
		if (kind === 2) {
			for (let i of [-1, 1]) {
				wing(i * 5.5, -3.1, 0.75);
				box(i * 5.5, 0.37, -3.1, 4.5, 0.75, 3.4, ochre);
				tower(i * 6.95, -3.45, 0.77, 1.03);
			}
		}
	}
	const geo = new T.BufferGeometry();
	for (const [name, arr, size] of [
		["position", pos, 3],
		["normal", norm, 3],
		["color", rgb, 3],
		["windowLight", lit, 1],
	])
		geo.setAttribute(name, new T.Float32BufferAttribute(arr, size));
	const mat = new T.MeshStandardMaterial({
		vertexColors: true,
		roughness: 0.85,
	});
	let glow = { value: 0 };
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.glow = glow;
		shader.vertexShader =
			"attribute float windowLight; varying float lightness;\n" +
			shader.vertexShader.replace(
				"#include <begin_vertex>",
				"#include <begin_vertex>\nlightness=windowLight;",
			);
		shader.fragmentShader =
			"varying float lightness; uniform float glow;\n" +
			shader.fragmentShader.replace(
				"#include <emissivemap_fragment>",
				"totalEmissiveRadiance += vec3(1.,.42,.085)*lightness*glow;",
			);
	};
	const mesh = new T.Mesh(geo, mat);
	mesh.castShadow = mesh.receiveShadow = true;
	if (kind === 1) mesh.scale.setScalar(0.39);
	return { mesh, bounds, glow };
}
