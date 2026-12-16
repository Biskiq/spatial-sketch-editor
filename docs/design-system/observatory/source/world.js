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
		cam = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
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
	function onGround(x, y) {
		let p = V((x / w) * 2 - 1, 1 - (y / h) * 2, 0).unproject(cam),
			d = cam.getWorldDirection(V());
		return p.addScaledVector(d, -p.y / d.y).toArray();
	}
	function view() {
		w = stage.clientWidth;
		h = stage.clientHeight;
		renderer.setSize(w, h, false);
		const both = stage.dataset.sky === "true";
		const pocket = w < 510 && h >= 455;
		stage.classList.toggle("mini", h < 445 && w < 540);
		stage.classList.toggle("short", h < 245);
		scale =
			zoom *
			Math.min(
				w / (kind === 2 ? 24 : both ? 16.8 : 14.5),
				(h - (both ? 120 : 60)) / 12.6,
			);
		scale = Math.max(scale, 3);
		const dx =
				panX +
				(both && kind !== 3
					? w * (pocket ? -0.025 : kind === 2 ? 0.045 : 0.085)
					: 0),
			dy =
				panY + (both && pocket && h < 626 ? h * 0.055 : both ? -h * 0.035 : 0);
		Object.assign(cam, {
			left: (-w * 0.5 - dx) / scale,
			right: (w * 0.5 - dx) / scale,
			top: (h * 0.5 + dy) / scale,
			bottom: (dy - h * 0.5) / scale,
		});
		const target = V(0, kind === 1 ? 1.05 : kind === 3 ? 0 : 2.7, 0);
		cam.position
			.setFromSphericalCoords(60, Math.PI / 2 - pitch, turn)
			.add(target);
		cam.lookAt(target);
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld();
		const vp = new T.Matrix4()
			.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
			.multiply(model.mesh.matrix);
		boxes = model.bounds.map((bound) => {
			const { min, max } = bound.clone().applyMatrix4(vp);
			return [
				((min.x + 1) * w) / 2,
				((1 - max.y) * h) / 2,
				((max.x + 1) * w) / 2,
				((1 - min.y) * h) / 2,
			];
		});
	}
	function frame(k = kind) {
		if (k !== kind) {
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
		panX = panY = 0;
		zoom = 1;
		turn = 0.52 + Math.PI;
		pitch = 0.46;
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
			cloud = [0, 0.12, 0.66, 0.9][r.weather];
		const color = (cold, hot) => new T.Color(cold).lerp(new T.Color(hot), day);
		const tone = (lo, hi, sunset) =>
			"#" +
			color(lo, hi)
				.lerp(new T.Color(sunset), warm * 0.76)
				.lerp(color("#263548", "#c0c9c9"), cloud * 0.86)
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
	// Conservative projected bounds. Reserve the entire dome including labels and targets.
	function place(reset = false) {
		const lower = h - (w < 550 ? 124 : 94);
		function fits(x, y, R) {
			const l = x - R - 18,
				t = y - R - 22,
				b = y + R * Math.sin(pitch) + 20,
				rt = x + R + 18;
			return (
				l > 3 &&
				rt < w - 3 &&
				t > 54 &&
				b < lower &&
				!(rt > w - 72 && t < 238) &&
				!boxes.some((q) => q[0] < rt && q[2] > l && q[1] < b && q[3] > t)
			);
		}
		if (reset) anchor = null;
		if (!anchor && w < 510 && h >= 455) {
			const R = Math.min(w * 0.19, 62);
			for (let y = R + 78; y < R + 164; y += 10) {
				if (fits(R + 38, y, R)) {
					anchor = { origin: onGround(R + 38, y), R };
					break;
				}
			}
		}
		if (!anchor && kind === 3) {
			const R = Math.min(160, h * 0.25, w * 0.24);
			if (fits(w * 0.5, h * 0.54, R))
				anchor = { origin: onGround(w * 0.5, h * 0.54), R };
		}
		if (!anchor && kind === 1) {
			const R = Math.min(78, h * 0.12, w * 0.14);
			if (fits(w * 0.34, h * 0.62, R))
				anchor = { origin: onGround(w * 0.34, h * 0.62), R };
		}
		if (!anchor) {
			for (const foreground of [true, false]) {
				for (
					let R = Math.min(kind === 1 ? 78 : 146, w * 0.16, h * 0.2);
					R >= Math.min(foreground ? 92 : 66, w * 0.17);
					R -= 5
				) {
					for (
						let y = lower - R * Math.sin(pitch) - 42;
						y >= Math.max(R + 74, foreground ? h * 0.55 : 0);
						y -= 14
					) {
						for (let x of [
							Math.max(R + 34, w * 0.175),
							R + 34,
							w - R - 34,
							w * 0.5,
						]) {
							if (fits(x, y, R)) {
								anchor = { origin: onGround(x, y), R };
								break;
							}
						}
						if (anchor) break;
					}
					if (anchor) break;
				}
				if (anchor) break;
			}
		}
		if (!anchor) return null;
		const [x, y] = project(anchor.origin);
		for (let R = anchor.R; R >= Math.min(62, anchor.R); R -= 5)
			if (fits(x, y, R)) {
				const at = (v, m = 1) =>
					project(anchor.origin.map((f, i) => f + (v[i] * R * m) / scale));
				return { at, x, y, R };
			}
		return null;
	}
	function axes() {
		let a = project([0, 0, 0]);
		return [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1],
		].map((v) => project(v).map((f, i) => (f - a[i]) / scale));
	}
	frame(0);
	return {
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
