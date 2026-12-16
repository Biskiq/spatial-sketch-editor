import * as T from "three";
import { garden } from "./garden";
import { clamp } from "./sky";
export function world(stage) {
	const renderer = new T.WebGLRenderer({
		alpha: true,
		antialias: true,
		canvas: stage.querySelector("canvas"),
	});
	renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = T.PCFShadowMap;
	const scene = new T.Scene(),
		ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 300),
		perspective = new T.PerspectiveCamera(54, 1, 0.1, 400),
		ray = new T.Raycaster();
	let cam = perspective,
		level = 0,
		cached = null;
	// The terrace, its supports and trim share the model camera and depth buffer.
	const terrace = new T.Group();
	function block(x, y, z, a, b, c, color) {
		const mesh = new T.Mesh(
			new T.BoxGeometry(a, b, c),
			new T.MeshStandardMaterial({ color }),
		);
		mesh.position.set(x, y, z);
		mesh.receiveShadow = mesh.castShadow = true;
		terrace.add(mesh);
	}
	block(9, 2.82, -5, 10, 0.36, 9, "#f4cf98");
	block(13.9, 2.82, -5, 0.24, 0.38, 9, "#d69b68");
	for (const x of [5, 7, 9, 11, 13])
		block(x, 2.63, -9.46, 0.95, 0.19, 0.15, "#c58451");
	for (const x of [4.6, 9, 13.4])
		for (const z of [-9, -1]) {
			block(x, 1.34, z, 0.56, 2.68, 0.56, "#eae0c5");
			block(x, 2.48, z, 0.88, 0.34, 0.88, "#c98650");
		}
	scene.add(terrace);
	const floor = () => (level ? 3 : 0);

	const amb = new T.HemisphereLight(),
		key = new T.DirectionalLight();
	key.castShadow = true;
	Object.assign(key.shadow.camera, {
		left: -12,
		right: 12,
		bottom: -12,
		top: 12,
		near: 1,
		far: 70,
	});
	key.shadow.mapSize.set(2048, 2048);
	key.shadow.normalBias = 0.022;
	key.shadow.bias = -0.00022;
	key.shadow.radius = 3;
	const ground = new T.Mesh(
		new T.PlaneGeometry(180, 180),
		new T.ShadowMaterial({ opacity: 0.17, color: 0x393138 }),
	);
	ground.rotation.x = -Math.PI / 2;
	ground.receiveShadow = true;
	const grid = new T.GridHelper(160, 160, 0x716956, 0x716956);
	grid.material.transparent = true;
	grid.material.opacity = 0.107;
	grid.material.depthWrite = false;
	grid.position.y = 0.004;
	scene.add(ground, key, amb, grid);
	let w,
		h,
		scale,
		model,
		kind,
		anchor,
		boxes = [],
		panX = 0,
		panY = 0,
		zoom = 1,
		turn = 0.52 + Math.PI,
		pitch = 0.46,
		gridOn = true;
	const V = (...a) => new T.Vector3(...a);
	const project = (p) => {
		const u = V(...p).project(cam);
		return [((u.x + 1) * w) / 2, ((1 - u.y) * h) / 2];
	};
	function cast(x, y) {
		ray.setFromCamera(new T.Vector2((x * 2) / w - 1, 1 - (y * 2) / h), cam);
	}
	function onGround(x, y, height = floor()) {
		cast(x, y);
		const point = ray.ray.intersectPlane(new T.Plane(V(0, 1, 0), -height), V());
		return point && point.distanceTo(cam.position) < 280
			? point.toArray()
			: null;
	}
	function hit(x, y) {
		if (kind === 3) return false;
		cast(x, y);
		const hits = ray.intersectObjects(
			terrace.visible ? [model.mesh, terrace] : [model.mesh],
			true,
		);
		return hits[0]?.object === model.mesh;
	}
	function setPosition(pos) {
		model.mesh.position.fromArray(pos);
		model.mesh.updateMatrix();
		view();
	}
	// The sample group has a circular plinth. Keep selection ink depth-tested.
	const footprint = new T.Group();
	for (const [size, color, y] of [
		[0.06, "#493927", 0.016],
		[0.033, "#f7cf89", 0.019],
	]) {
		const outline = new T.Mesh(
			new T.RingGeometry(1 - size / 6, 1 + size / 6, 160),
			new T.MeshBasicMaterial({ color, depthWrite: false }),
		);
		outline.rotation.x = -Math.PI / 2;
		outline.position.y = y;
		outline.renderOrder = footprint.children.length + 1;
		footprint.add(outline);
	}
	scene.add(footprint);
	function selectMarks(show) {
		footprint.visible = show;
		footprint.position.copy(model.mesh.position);
		const size = (kind === 2 ? 8.5 : 5.85) * model.mesh.scale.x;
		footprint.scale.set(size, 1, size);
	}
	const focus = V(0, 0, 0);
	function view() {
		w = stage.clientWidth;
		h = stage.clientHeight;
		renderer.setSize(w, h, false);

		const pocket = w < 510 && h >= 455;
		stage.classList.toggle("mini", h < 445 && w < 540);
		stage.classList.toggle("short", h < 245);
		const multi = kind === 4;
		const span = multi ? 28 : kind === 2 ? 24 : 17.1;
		scale = Math.max(2, Math.min(w / span, (h - 114) / (multi ? 14 : 13.7)));
		const dx =
				panX +
				(!multi && kind !== 3
					? w * (pocket ? -0.03 : kind === 2 ? 0.04 : 0.08)
					: 0),
			dy = panY + (pocket && h < 626 ? h * 0.045 : -h * 0.035);
		const target = multi
			? V(4.4, 2.45, -2.2)
			: V(0, kind === 1 ? 1.05 : kind === 3 ? 0 : 2.7, 0).add(focus);
		let distance = 60;
		if (cam === perspective) {
			cam.aspect = w / h;
			distance = Math.max(
				12,
				h / (2 * Math.tan((cam.fov * Math.PI) / 360) * scale),
			);
			cam.zoom = zoom;
			cam.setViewOffset(w, h, -dx, -dy, w, h);
		} else {
			scale *= zoom;
			Object.assign(cam, {
				left: (-w / 2 - dx) / scale,
				right: (w / 2 - dx) / scale,
				top: (h / 2 + dy) / scale,
				bottom: (dy - h / 2) / scale,
			});
		}
		cam.position
			.setFromSphericalCoords(distance, Math.PI / 2 - pitch, turn)
			.add(target);
		cam.lookAt(target);
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld();
		terrace.updateMatrixWorld();
		const vp = new T.Matrix4()
			.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
			.multiply(model.mesh.matrix);
		const obstacles = model.bounds.map((bound) =>
			bound.clone().applyMatrix4(vp),
		);
		if (multi) {
			const screen = new T.Matrix4().multiplyMatrices(
				cam.projectionMatrix,
				cam.matrixWorldInverse,
			);
			for (const item of terrace.children) {
				if (level) continue;
				obstacles.push(new T.Box3().setFromObject(item).applyMatrix4(screen));
			}
		}
		boxes = obstacles.map(({ min, max }) => {
			return [
				((min.x + 1) * w) / 2,
				((1 - max.y) * h) / 2,
				((max.x + 1) * w) / 2,
				((1 - min.y) * h) / 2,
			];
		});
	}
	function frame(k = kind, position) {
		if (k !== kind) {
			level = k === 4 ? 1 : 0;
			terrace.visible = k === 4;
			if (model) {
				scene.remove(model.mesh);
				model.mesh.geometry.dispose();
				model.mesh.material.dispose();
			}
			model = garden((kind = k));
			model.mesh.rotation.y = Math.PI;
			scene.add(model.mesh);
			model.mesh.updateMatrix();
		}
		if (position) model.mesh.position.fromArray(position);
		model.mesh.updateMatrix();
		focus.copy(model.mesh.position);
		grid.position.y = floor() + 0.004;
		panX = panY = 0;
		zoom = 1;
		turn = (kind === 4 ? 0.12 : 0.52) + Math.PI;
		pitch = kind === 4 ? 0.56 : 0.46;
		anchor = null;
		view();
	}
	function nav(x, y, mode) {
		if (mode === "zoom") zoom = clamp(zoom * x, 0.36, 4);
		else if (mode === "pan") {
			panX += x;
			panY += y;
		} else {
			turn -= x * 0.009;
			pitch = clamp(pitch + y * 0.008, 0.19, 1.42);
		}
		view();
	}
	function paint(r, paper) {
		const a = r.sun.altitudeDegrees,
			day = clamp((a + 9) / 19),
			night = 1 - clamp((a + 15) / 11),
			warm = Math.exp(-((a + 1) ** 2) / 110),
			cloud =
				(r.s.clouds?.coverage ?? 0) *
				(1 - Math.exp(-(r.s.clouds?.opticalDepth ?? 0) * 0.45));
		const haze = Math.min(1, Math.sqrt(r.s.atmosphere.aerosolOpticalDepth / 3));
		stage.style.setProperty("--rain", r.s.clouds?.precipitation ?? 0);
		stage.style.setProperty("--haze", haze);
		stage.style.setProperty("--hazeColor", a < -6 ? "#506482" : "#eee6ce");
		const color = (cold, hot) => new T.Color(cold).lerp(new T.Color(hot), day);
		const tone = (lo, hi, sunset) =>
			"#" +
			color(lo, hi)
				.lerp(new T.Color(sunset), warm * 0.76)
				.lerp(color("#263548", "#c0c9c9"), cloud * 0.86)
				.lerp(color("#445266", "#f0deca"), haze * 0.7)
				.getHexString();
		stage.style.setProperty(
			"--top",
			paper ? "#dfdfd4" : tone("#182940", "#bad6df", "#bbabc5"),
		);
		stage.style.setProperty(
			"--mid",
			paper ? "#f5f1e6" : tone("#405472", "#f9f0db", "#ffbb91"),
		);
		stage.style.setProperty(
			"--low",
			paper ? "#e4dfd0" : tone("#1b2d44", "#ddd8bc", "#c58780"),
		);
		stage.classList.toggle("dark", !paper && a < -7);
		stage.classList.toggle("wet", r.weather === 3 && !paper);
		const moon = r.sunLux === 0;
		key.position
			.fromArray((moon ? r.moon : r.sun).direction)
			.multiplyScalar(32);
		key.intensity = moon
			? Math.sqrt(r.moonLux / 0.25) * 1.66
			: Math.sqrt(r.sunLux / 100000) * 3.06;
		key.color.set(moon ? "#b5d5ff" : "#ffebc7");
		if (!moon) key.color.lerp(new T.Color("#ff8742"), warm);
		amb.color
			.copy(color("#8eacfe", "#fff6eb"))
			.lerp(new T.Color("#ffc1b7"), warm * 0.42);
		amb.groundColor.copy(color("#5b6093", "#ffcbab"));
		amb.intensity =
			0.56 + 1.19 * day + 0.35 * warm + cloud * 0.25 * day + (paper ? 0.38 : 0);
		model.glow.value = 0.96 * night + 0.39 * warm;
		grid.visible = gridOn;
		grid.material.color.set(a < -7 && !paper ? "#d5e3eb" : "#695348");
		ground.material.opacity = clamp(key.intensity * 0.105, 0, 0.21);
		renderer.render(scene, cam);
	}
	// One plane anchor, real projection and a zoom-compensated display radius.
	function location(origin, R) {
		if (!origin || Math.hypot(origin[0], origin[2]) > 48) return null;
		const [x, y] = project(origin);
		const eye = V(...origin).applyMatrix4(cam.matrixWorldInverse);
		const pixels =
			cam === ortho
				? scale
				: (h * cam.projectionMatrix.elements[5]) / (-2 * eye.z);
		if (pixels <= 0 || !Number.isFinite(x + y)) return null;
		if (cam === perspective && (cam.position.y - floor()) / -eye.z < 0.15)
			return null;
		const radius = R / pixels;
		if (cam === perspective && radius * 1.2 >= -eye.z) return null;
		if (
			level &&
			(Math.abs(origin[0] - 9) + radius * 1.06 > 5 ||
				Math.abs(origin[2] + 5) + radius * 1.06 > 4.5)
		)
			return null;
		if (
			!level &&
			kind === 4 &&
			Math.abs(origin[0] - 9) < 5 + radius &&
			Math.abs(origin[2] + 5) < 4.5 + radius
		)
			return null;
		const at = (v, m = 1) =>
			project(origin.map((f, i) => f + v[i] * radius * m));
		let l = Infinity,
			t = Infinity,
			b = -Infinity,
			rt = -Infinity;
		for (let i = 0; i < 32; i++)
			for (let j = 0; j <= 6; j++) {
				const a = (i * Math.PI) / 16,
					e = (j * Math.PI) / 12;
				const [u, v] = at(
					[Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)],
					j ? 1 : 1.07,
				);
				l = Math.min(l, u);
				rt = Math.max(rt, u);
				t = Math.min(t, v);
				b = Math.max(b, v);
			}
		l -= 21;
		t -= 22;
		rt += 21;
		b += 21;
		if (
			l < 4 ||
			rt > w - 4 ||
			t < 52 ||
			b > h - 6 ||
			boxes.some((q) => q[0] < rt && q[2] > l && q[1] < b && q[3] > t)
		)
			return null;
		return { x, y, R, at, origin };
	}
	function place(reset = false, request = null) {
		if (reset) {
			anchor = null;
			cached = null;
		}
		const rect = stage.getBoundingClientRect();
		const chrome = Array.from(
			stage.querySelectorAll("#dock,#chosen,#top,.tools,#axis,#mini"),
		)
			.filter((el) => !el.hidden)
			.map((el) => {
				const a = el.getBoundingClientRect();
				return [
					a.left - rect.left - 4,
					a.top - rect.top - 4,
					a.right - rect.left + 4,
					a.bottom - rect.top + 4,
				];
			});
		const key = JSON.stringify(chrome);
		if (!request && cached?.key === key && cached.boxes === boxes)
			return cached.result;
		const before = boxes.length;
		boxes.push(...chrome);
		if (footprint.visible) {
			const edge = footprint.scale.x + 0.09;
			const corners = Array.from({ length: 40 }, (_, i) =>
				project([
					footprint.position.x + edge * Math.sin((i * Math.PI) / 20),
					0.02,
					footprint.position.z + edge * Math.cos((i * Math.PI) / 20),
				]),
			);
			const xs = corners.map((q) => q[0]),
				ys = corners.map((q) => q[1]);
			boxes.push([
				Math.min(...xs),
				Math.min(...ys),
				Math.max(...xs),
				Math.max(...ys),
			]);
		}
		const tryPoint = (origin, R) => {
			for (let size = R; size >= 52; size -= 6) {
				const candidate = location(origin, size);
				if (candidate) return candidate;
			}
			return null;
		};
		let p = null;
		const R = Math.max(
			58,
			Math.min(level ? 104 : kind === 1 ? 78 : 144, w * 0.18, h * 0.2),
		);
		if (request) p = tryPoint(onGround(...request), R);
		else if (anchor) p = tryPoint(anchor.origin, anchor.R);
		else {
			if (level)
				for (const origin of [
					[9, 3, -5],
					[8.2, 3, -6],
					[7, 3, -6.7],
					[9.75, 3, -3.1],
					[7, 3, -3],
				]) {
					const q = tryPoint(origin, R);
					if (q && (!p || q.R > p.R)) p = q;
				}
			if (kind === 3) p = tryPoint(onGround(w * 0.5, h * 0.54), R);
			if (kind === 1) p = tryPoint(onGround(w * 0.3, h * 0.62), R);
			if (!p && !level) {
				const points = [
					[0.185, 0.695],
					[0.175, 0.73],
					[0.2, 0.66],
					[0.19, 0.33],
					[0.81, 0.67],
					[0.28, 0.76],
					[0.75, 0.34],
					[0.5, 0.68],
					[0.28, 0.26],
					[0.52, 0.31],
				];
				for (let y = 0.78; y > 0.19; y -= 0.1)
					for (let x = 0.13; x <= 0.88; x += 0.095) points.push([x, y]);
				for (const [u, v] of points) {
					const origin = onGround(u * w, v * h);
					if (!origin || Math.hypot(origin[0], origin[2]) > 48) continue;
					const q = tryPoint(origin, R);
					if (q && (!p || q.R > p.R + 24)) p = q;
					if (p && p.R >= R - 10) break;
				}
			}
		}
		boxes.length = before;
		if (p && (request || !anchor)) anchor = { origin: p.origin, R: p.R };
		if (!request || p) cached = { key, boxes, result: p };
		return p;
	}
	function axes() {
		return [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1],
		].map((v) => {
			const a = V(...v).transformDirection(cam.matrixWorldInverse);
			return [a.x, -a.y];
		});
	}
	frame(0);
	return {
		hit,
		onGround,
		setPosition,
		selectMarks,
		get position() {
			return model.mesh.position.toArray();
		},
		get level() {
			return level;
		},
		floorSwitch() {
			level = level ? 0 : 1;
			grid.position.y = floor() + 0.004;
			anchor = null;
			view();
		},
		get isPerspective() {
			return cam === perspective;
		},
		projectSwitch() {
			cam = cam === perspective ? ortho : perspective;
			view();
		},
		paint,
		place,
		frame,
		view,
		nav,
		axes,
		toggleGrid: () => (gridOn = !gridOn),
		get zoom() {
			return zoom;
		},
	};
}
