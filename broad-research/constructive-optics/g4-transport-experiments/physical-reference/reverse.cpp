// Reverse reference: paths from the sensors back to the lights, in FP64. Rooms are one-sided
// rectangles, lights are joined to by images in the panes, gloss is drawn from the normals of the
// microfacets. No code is shared with `forward.cpp` or production; inputs/<room>.txt is.
//
//   clang++ -O3 -std=c++20 -mcpu=native reverse.cpp -o reverse
//   ./reverse <room> <day|lamps|glass> <paths per sensor and batch> <batches> <seed> <out prefix>
//             sensors=<file> [contact=glued] [colour=waves] [only=<sensor>] [threads=N]
//
// `day` leaves out what a sun or moon sends through a glass body before anything opaque (classes 2,
// 5, 6 there): a chance meeting with a disc that small never ends. `glass` finds class 2 by aiming
// at the bodies. Values are flux on the sensor, by the classes of `forward.cpp`.
#include <array>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
typedef double F;
const F pi = std::acos(-1.0), FAR = 1e30, OFF = 1e-9;
struct Vec {
	F v[3];
	F &operator[](int i) { return v[i]; }
	F operator[](int i) const { return v[i]; }
};
static Vec add(const Vec &a, const Vec &b, F s = 1) { return {a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]}; }
static Vec mul(const Vec &a, F s) { return {a[0] * s, a[1] * s, a[2] * s}; }
static Vec by(const Vec &a, const Vec &b) { return {a[0] * b[0], a[1] * b[1], a[2] * b[2]}; }
static F in(const Vec &a, const Vec &b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
static F len(const Vec &a) { return std::sqrt(in(a, a)); }
static Vec norm(const Vec &a) { return mul(a, 1 / len(a)); }
static F lum(const Vec &a) { return in(a, {.2126, .7152, .0722}); }
// A turn that takes z to n (Duff et al. 2017).
static Vec turnTo(const Vec &n, const Vec &w) {
	const F s = std::copysign(1.0, n[2]), a = -1 / (s + n[2]), b = n[0] * n[1] * a;
	return add(add(mul({1 + s * n[0] * n[0] * a, s * b, -s * n[0]}, w[0]), {b, s + n[1] * n[1] * a, -n[1]}, w[1]), n, w[2]);
}

// ---- wavelengths, tabulated on their own steps ----
struct Colours {
	static const int N = 4000;
	std::vector<Vec> up, down;
	static F nm(int i) { return 380 + 400 * (i + .5) / N; }
	Colours() : up(N), down(N) {
		auto s = [](F a, F b, F x) { x = (x - a) / (b - a); return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x); };
		auto g = [](F l, F m, F lo, F hi) { const F q = (l - m) * (l < m ? 1 / lo : 1 / hi); return std::exp(-q * q / 2); };
		const F to[3][3] = {{3.2404542, -1.5371385, -.4985314}, {-.969266, 1.8760108, .041556}, {.0556434, -.2040259, 1.0572252}};
		F m[3][6] = {};
		for (int i = 0; i < N; i++) {
			const F l = nm(i), r = s(570, 600, l), b = 1 - s(480, 510, l);
			up[i] = {r, 1 - r - b, b};
			const F xyz[3] = {1.056 * g(l, 599.8, 37.9, 31.0) + .362 * g(l, 442.0, 16.0, 26.7) - .065 * g(l, 501.1, 20.4, 26.2),
				.821 * g(l, 568.8, 46.9, 40.5) + .286 * g(l, 530.9, 16.3, 31.1), 1.217 * g(l, 437.0, 11.8, 36.0) + .681 * g(l, 459.0, 26.0, 13.8)};
			for (int c = 0; c < 3; c++) down[i][c] = to[c][0] * xyz[0] + to[c][1] * xyz[1] + to[c][2] * xyz[2];
			for (int j = 0; j < 3; j++) for (int k = 0; k < 3; k++) m[k][j] += up[i][j] * down[i][k] / N;
		}
		// Solve m^T-side weights by elimination: down' = A down with A (sum up down^T)^T = 1.
		for (int j = 0; j < 3; j++) m[j][3 + j] = 1;
		for (int c = 0; c < 3; c++) {
			int p = c;
			for (int r = c; r < 3; r++) if (std::fabs(m[r][c]) > std::fabs(m[p][c])) p = r;
			std::swap(m[c], m[p]);
			const F q = m[c][c];
			for (F &x : m[c]) x /= q;
			for (int r = 0; r < 3; r++) if (r != c) { const F f = m[r][c]; for (int k = 0; k < 6; k++) m[r][k] -= f * m[c][k]; }
		}
		for (Vec &d : down) { const Vec t = d; for (int r = 0; r < 3; r++) d[r] = m[r][3] * t[0] + m[r][4] * t[1] + m[r][5] * t[2]; }
	}
} const colours;

// ---- numbers of the scene ----
struct Skin { Vec rho{}, f0{}; F a = 1, metal = 0, eta = 0; Vec base{}; F mean = 0; std::vector<F> e; bool dead = false; };
struct Sun { std::string id; Vec to, L; F sin; };
struct Lamp { std::string id; Vec at, I; F range; bool shadow; };
struct Sky { std::string id; int nx, ny; std::vector<Vec> L; };
std::map<std::string, Skin> skins;
std::vector<Sun> suns;
std::vector<Lamp> lamps;
std::vector<Sky> skies;
Vec paneColour;
bool glued = false, waves = false;

static F fresnel(F c, F eta) { // by amplitudes of the two polarisations, with Snell's sine
	const F st = std::sqrt(std::max(0., 1 - c * c)) / eta;
	if (st >= 1) return 1;
	const F ct = std::sqrt((1 - st) * (1 + st)), a = (c - eta * ct) / (c + eta * ct), b = (ct - eta * c) / (ct + eta * c);
	return .5 * (a * a + b * b);
}
static F tail(F c, F a) { return std::sqrt(c * c + a * a * (1 - c * c)); }
// G2 / (4 cosO cosI) of correlated heights, in its closed form.
static F visible(F o, F i, F a) { return .5 / (o * tail(i, a) + i * tail(o, a)); }
static F facets(F h, F a) { const F q = h * h * (a * a - 1) + 1; return a * a / (pi * q * q); }
static Vec schlick(const Vec &f, F c) { const F m = 1 - c, w = m * m * m * m * m; return {f[0] + (1 - f[0]) * w, f[1] + (1 - f[1]) * w, f[2] + (1 - f[2]) * w}; }
static void finish(Skin &s, F rough) {
	rough = std::max(rough, .045);
	s.a = rough * rough;
	const F top = std::max({s.f0[0], s.f0[1], s.f0[2]});
	if (top == 0) { s.base = s.rho; return; }
	s.eta = 2 / (1 - std::sqrt(top)) - 1;
	if (s.metal == 1) return;
	// Albedo of the clear coat over half vectors, at nodes in the cosine.
	const int N = 48, T = 600, P = 128;
	s.e.assign(N + 1, 0);
	for (int n = 0; n <= N; n++) {
		const F c = std::max(.002, F(n) / N), so = std::sqrt(1 - c * c);
		for (int t = 0; t < T; t++) {
			const F u = (t + .5) / T, h2 = (1 - u) / (1 + (s.a * s.a - 1) * u), h = std::sqrt(h2), sh = std::sqrt(1 - h2);
			for (int p = 0; p < P; p++) {
				const F oh = so * sh * std::cos(pi * (p + .5) / P) + c * h, i = 2 * oh * h - c;
				if (oh > 0 && i > 0) s.e[n] += fresnel(oh, s.eta) * visible(c, i, s.a) * 4 * oh * i / h / T / P;
			}
		}
	}
	for (int k = 0; k < 2000; k++) { const F c = std::sqrt((k + .5) / 2000) * N; const int n = std::min<int>(c, N - 1); s.mean += (s.e[n] + (c - n) * (s.e[n + 1] - s.e[n])) / 2000; }
	for (int c = 0; c < 3; c++) { s.base[c] = s.rho[c] / (1 - s.mean); if (s.metal == 0) s.base[c] = std::min(1., s.base[c]); }
}
static F coat(const Skin &s, F c) {
	if (s.e.empty()) return 1;
	const F x = c * (s.e.size() - 1);
	const int n = std::min<int>(x, s.e.size() - 2);
	return 1 - s.e[n] - (x - n) * (s.e[n + 1] - s.e[n]);
}
static F matte(const Skin &s, F o, F i) { return coat(s, o) * coat(s, i) / (pi * (1 - s.mean)); }
static Vec gloss(const Skin &s, const Vec &o, const Vec &i) { // in the frame of the surface
	if (s.eta == 0 || o[2] <= 0 || i[2] <= 0) return {};
	const Vec h = norm(add(o, i));
	const F oh = in(o, h), k = facets(h[2], s.a) * visible(o[2], i[2], s.a), f = fresnel(oh, s.eta);
	return mul(s.metal == 0 ? Vec{f, f, f} : schlick(s.f0, oh), k);
}

// ---- rooms as faces ----
struct Rect { int axis, sign; F at, a0, b0, a1, b1; int skin; };
struct Glass { bool sphere; Vec c; F r; Vec half{}, ax{1, 0, 0}, az{0, 0, 1}; F n, cauchy = 0; Vec k; bool rests = false; };
struct Round { bool sphere; Vec c; F r, half; int skin; };
struct Window { int axis; F at, a0, b0, a1, b1; };
std::vector<Skin> skinOf;
std::vector<Rect> faces;
std::vector<Glass> glasses;
std::vector<Round> rounds;
std::vector<Window> windows;
struct Aim { Vec c; F r; };
const int MOST = 256;
std::vector<Aim> aims; // what glass or metal is worth a look, and its images in the panes
static int skin(const std::string &id) {
	static std::map<std::string, int> had;
	if (had.count(id)) return had[id];
	if (id == "dead") { skinOf.push_back({}); skinOf.back().dead = true; } else skinOf.push_back(skins.at(id));
	return had[id] = skinOf.size() - 1;
}
struct Cut { F a0, b0, a1, b1; bool glass = false; };
// One face with openings: the strips that remain between the edges of the openings.
static void face(int axis, int sign, F at, F a0, F b0, F a1, F b1, int s, const std::vector<Cut> &cuts = {}) {
	std::vector<F> edges{a0, a1};
	for (const Cut &c : cuts) { edges.push_back(std::clamp(c.a0, a0, a1)); edges.push_back(std::clamp(c.a1, a0, a1)); }
	std::sort(edges.begin(), edges.end());
	for (size_t i = 0; i + 1 < edges.size(); i++) {
		const F x0 = edges[i], x1 = edges[i + 1], m = (x0 + x1) / 2;
		if (x1 - x0 < 1e-12) continue;
		F y = b0;
		std::vector<Cut> here;
		for (const Cut &c : cuts) if (c.a0 < m && c.a1 > m) here.push_back(c);
		std::sort(here.begin(), here.end(), [](const Cut &p, const Cut &q) { return p.b0 < q.b0; });
		for (const Cut &c : here) { if (c.b0 > y + 1e-12) faces.push_back({axis, sign, at, x0, y, x1, c.b0, s}); y = c.b1; }
		if (b1 > y + 1e-12) faces.push_back({axis, sign, at, x0, y, x1, b1, s});
	}
}
static void solid(F x0, F y0, F z0, F x1, F y1, F z1, int s, int top = -1) {
	face(0, -1, x0, y0, z0, y1, z1, s); face(0, 1, x1, y0, z0, y1, z1, s);
	face(1, -1, y0, x0, z0, x1, z1, s); face(1, 1, y1, x0, z0, x1, z1, top < 0 ? s : top);
	face(2, -1, z0, x0, y0, x1, y1, s); face(2, 1, z1, x0, y0, x1, y1, s);
}
static void around(F x, F y0, F z, F w, F h, F d, int s) { solid(x - w / 2, y0, z - d / 2, x + w / 2, y0 + h, z + d / 2, s); }
// Reveals, sill and head of an opening through a wall that spans p0..p1 in depth.
static void reveal(int along, F p0, F p1, const Cut &c, F ground, int s) { // c: a along, b height
	if (along == 0) {
		face(0, 1, c.a0, c.b0, p0, c.b1, p1, s); face(0, -1, c.a1, c.b0, p0, c.b1, p1, s);
		if (c.b0 > ground) face(1, 1, c.b0, c.a0, p0, c.a1, p1, s);
		face(1, -1, c.b1, c.a0, p0, c.a1, p1, s);
		if (c.glass) windows.push_back({2, (p0 + p1) / 2, c.a0, c.b0, c.a1, c.b1});
	} else {
		face(2, 1, c.a0, p0, c.b0, p1, c.b1, s); face(2, -1, c.a1, p0, c.b0, p1, c.b1, s);
		if (c.b0 > ground) face(1, 1, c.b0, p0, c.a0, p1, c.a1, s);
		face(1, -1, c.b1, p0, c.a0, p1, c.a1, s);
		if (c.glass) windows.push_back({0, (p0 + p1) / 2, c.b0, c.a0, c.b1, c.a1});
	}
}
static std::vector<Cut> stood(std::vector<Cut> c) { for (Cut &q : c) std::swap(q.a0, q.b0), std::swap(q.a1, q.b1); return c; }
// Four walls: an outer and an inner skin. Openings by side: north, south, west, east.
static void shell(F X, F Z, F y0, F y1, const std::vector<Cut> side[4], int s) {
	face(2, -1, -.1, -.1, y0, X + .1, y1, s, side[0]); face(2, 1, .1, .1, y0, X - .1, y1, s, side[0]);
	face(2, 1, Z + .1, -.1, y0, X + .1, y1, s, side[1]); face(2, -1, Z - .1, .1, y0, X - .1, y1, s, side[1]);
	face(0, -1, -.1, y0, -.1, y1, Z + .1, s, stood(side[2])); face(0, 1, .1, y0, .1, y1, Z - .1, s, stood(side[2]));
	face(0, 1, X + .1, y0, -.1, y1, Z + .1, s, stood(side[3])); face(0, -1, X - .1, y0, .1, y1, Z - .1, s, stood(side[3]));
	const F depth[4][2] = {{-.1, .1}, {Z - .1, Z + .1}, {-.1, .1}, {X - .1, X + .1}};
	for (int k = 0; k < 4; k++) for (const Cut &c : side[k]) reveal(k < 2 ? 0 : 2, depth[k][0], depth[k][1], c, y0, s);
	for (int up = 0; up < 2; up++) face(1, up ? 1 : -1, up ? y1 : y0, -.1, -.1, X + .1, Z + .1, s, {{.1, .1, X - .1, Z - .1}});
}
static void partition(int along, F mid, F a, F b, F h, const std::vector<Cut> &doors, int s) {
	if (along == 0) { face(2, -1, mid - .1, a, 0, b, h, s, doors); face(2, 1, mid + .1, a, 0, b, h, s, doors); }
	else { face(0, -1, mid - .1, 0, a, h, b, s, stood(doors)); face(0, 1, mid + .1, 0, a, h, b, s, stood(doors)); }
	for (const Cut &c : doors) reveal(along, mid - .1, mid + .1, c, 0, s);
	if (along == 0) face(1, 1, h, a, mid - .1, b, mid + .1, s); else face(1, 1, h, mid - .1, a, mid + .1, b, s);
}
static Vec sigma(F r, F g, F b, F d) { return {std::log(1 / r) / d, std::log(1 / g) / d, std::log(1 / b) / d}; }
static void gallery() {
	const int wall = skin("4416d9e1"), slab = skin("02a62183"), dead = skin("dead"), lid = skin("0f3ba75c"), wood = skin("0b81018f"), card = skin("41e3edd2"), stone = skin("a4668c1e"), bench = skin("95e29bd9");
	const std::vector<Cut> sides[4] = {{{1.35, .95, 3.25, 2.45, true}, {5.9, .95, 8.1, 2.45, true}, {10.75, .95, 12.65, 2.45, true}}, {{6.1, 1.05, 7.9, 2.45, true}}, {}, {{3.2, .85, 5.8, 2.65, true}}};
	shell(14, 9, 0, 3.2, sides, wall);
	for (F x : {4.6, 9.4}) partition(2, x, .1, 8.9, 3.2, {{3.85, 0, 5.15, 2.25}}, wall);
	const F rooms[4] = {0, 4.6, 9.4, 14};
	const char *floors[3] = {"5eff2aa3", "3b5b953f", "99a240fc"};
	for (int k = 0; k < 3; k++) {
		face(1, 1, 0, rooms[k], 0, rooms[k + 1], 9, skin(floors[k]));
		face(1, -1, 3.2, rooms[k] + .1, .1, rooms[k + 1] - .1, 8.9, lid);
		face(1, 1, 3.2 + 1e-6, rooms[k] + .1, .1, rooms[k + 1] - .1, 8.9, dead);
	}
	face(1, -1, -.3, 0, 0, 14, 9, slab);
	face(0, -1, 0, -.3, 0, 0, 9, slab); face(0, 1, 14, -.3, 0, 0, 9, slab); face(2, -1, 0, 0, -.3, 14, 0, slab); face(2, 1, 9, 0, -.3, 14, 0, slab);
	around(2.1, 0, 2.9, .95, .84, .95, stone); around(6.2, 0, 4.7, .95, .84, .95, skin("ffee7169"));
	around(7.9, 0, 2.1, .8, .6, .8, stone); around(11.4, 0, 4.4, .9, .6, .9, skin("950ac9c2"));
	around(2.3, 0, 7.4, 1.9, .44, .55, bench); around(7.2, 0, 7.4, 1.9, .44, .55, bench);
	around(13.84, .9, 2.7, .05, 1.5, 1, skin("dc9334c9"));
	// The picture: a ring of timber, a mat with an opening, the print in it and a board below.
	const std::vector<Cut> hole{{6.84, 2.84, 8.16, 3.86}};
	face(1, 1, .065, 6.822, 2.822, 8.178, 3.878, wood, hole); face(1, -1, .04, 6.822, 2.822, 8.178, 3.878, wood, hole);
	face(0, -1, 6.822, .04, 2.822, .065, 3.878, wood); face(0, 1, 8.178, .04, 2.822, .065, 3.878, wood);
	face(2, -1, 2.822, 6.822, .04, 8.178, .065, wood); face(2, 1, 3.878, 6.822, .04, 8.178, .065, wood);
	face(0, 1, 6.84, .04, 2.84, .065, 3.86, wood); face(0, -1, 8.16, .04, 2.84, .065, 3.86, wood);
	face(2, 1, 2.84, 6.84, .04, 8.16, .065, wood); face(2, -1, 3.86, 6.84, .04, 8.16, .065, wood);
	face(1, 1, .042, 6.84, 2.84, 8.16, 3.86, card, {{6.9, 2.9, 8.1, 3.8}});
	face(1, 1, .04, 6.9, 2.9, 8.1, 3.8, skin("2f714ace"));
	face(1, 1, .036, 6.84, 2.84, 8.16, 3.86, card);
	rounds.push_back({true, {2.1, 1.23, 2.9}, .38, 0, skin("fbdbdfae")});
	rounds.push_back({false, {7.9, .96, 2.1}, .28, .36, skin("1ee26669")});
	glasses.push_back({true, {6.2, 1.2, 4.7}, .34, {}, {1, 0, 0}, {0, 0, 1}, 1.52, 0, sigma(.93, .98, .96, .6)});
	const F c = std::cos(.18), s = std::sin(.18);
	glasses.push_back({false, {11.4, 1.0 + 1e-6, 4.4}, std::hypot(.25, .4, .21), {.25, .4, .21}, {c, 0, -s}, {s, 0, c}, 1.49, .008, sigma(.96, .72, .36, .8), true});
	aims.push_back({{13.84, 1.65, 2.7}, std::hypot(.025, .75, .5)});
}
static void hall() {
	const int wall = skin("dfe9a3cb"), slab = skin("98565f5e"), marble = skin("a40d313d"), stone = skin("e9ab064f"), column = skin("80bab0b1"), plinth = skin("5ae506b6");
	std::vector<Cut> low[4], high[4];
	for (F x : {1.8, 7.8, 13.8, 19.8}) low[0].push_back({x, .6, x + 2.4, 3.2, true});
	for (F x : {4.2, 10.2, 16.2}) high[1].push_back({x, 5.5, x + 3.6, 7.9, true});
	high[3].push_back({5, 5.5, 7, 7.5, true});
	shell(24, 16, 0, 4.2, low, wall);
	shell(24, 16, 4.5, 8.5, high, wall);
	partition(0, 2.5, .1, 23.9, 4.2, {{1.6, 0, 2.8, 2.4}, {13.2, 0, 14.8, 2.8}}, wall);
	partition(2, 5, 2.6, 15.9, 4.2, {{11.8, 0, 13.2, 2.6}}, wall);
	// The corner room: the long wall ends flush with the face of the short one.
	const std::vector<Cut> door{{14.35, 0, 15.25, 2.2}};
	face(0, -1, 19.9, 0, 11.9, 4.2, 15.9, wall, stood(door)); face(0, 1, 20.1, 0, 12.1, 4.2, 15.9, wall, stood(door));
	reveal(2, 19.9, 20.1, door[0], 0, wall);
	face(2, -1, 11.9, 19.9, 0, 23.9, 4.2, wall); face(2, 1, 12.1, 20.1, 0, 23.9, 4.2, wall);
	const std::vector<Cut> wells{{6.5, 5.5, 11.5, 11.5}, {13.5, 5.5, 18.5, 11.5}};
	face(1, 1, 0, 0, 0, 24, 16, marble); face(1, -1, -.3, 0, 0, 24, 16, slab);
	face(1, 1, 4.5, 0, 0, 24, 16, stone, wells); face(1, -1, 4.2, 0, 0, 24, 16, slab, wells);
	face(1, 1, 8.8, 0, 0, 24, 16, slab); face(1, -1, 8.5, 0, 0, 24, 16, slab);
	for (auto [y0, y1] : {std::pair<F, F>{-.3, 0}, {4.2, 4.5}, {8.5, 8.8}}) {
		face(0, -1, 0, y0, 0, y1, 16, slab); face(0, 1, 24, y0, 0, y1, 16, slab); face(2, -1, 0, 0, y0, 24, y1, slab); face(2, 1, 16, 0, y0, 24, y1, slab);
	}
	for (const Cut &w : wells) {
		face(0, 1, w.a0, 4.2, w.b0, 4.5, w.b1, slab); face(0, -1, w.a1, 4.2, w.b0, 4.5, w.b1, slab);
		face(2, 1, w.b0, w.a0, 4.2, w.a1, 4.5, slab); face(2, -1, w.b1, w.a0, 4.2, w.a1, 4.5, slab);
	}
	for (int k = 0; k < 3; k++) { around(7 + 5 * k, 0, 12, .5, 4.2, .5, column); around(9.5 + 5 * k, 0, 5, .5, 4.2, .5, column); }
	around(9, 0, 8.5, .95, .84, .95, plinth); around(20.5, 4.5, 6, .95, .84, .95, plinth); around(16, 0, 8, .95, .84, .95, plinth); around(9, 0, 1.3, .95, .84, .95, plinth);
	rounds.push_back({true, {20.5, 5.73, 6}, .38, 0, skin("c731f92e")});
	rounds.push_back({false, {16, 1.21, 8}, .28, .36, skin("08f532a0")});
	glasses.push_back({true, {9, 1.2, 8.5}, .34, {}, {1, 0, 0}, {0, 0, 1}, 1.52, 0, sigma(.93, .98, .96, .6)});
	glasses.push_back({false, {9, 1.25, 1.3}, std::hypot(.25, .4, .21), {.25, .4, .21}, {1, 0, 0}, {0, 0, 1}, 1.49, .008, sigma(.96, .72, .36, .8)});
}

static void east() { // the bay of the C2 oracle
	const int plaster = skin("eastbay0");
	face(1, 1, 0, 0, 0, 14, 9, plaster);
	around(11.4, 0, 4.4, .9, .6, .9, plaster);
	windows.push_back({0, 14, .85, 3.2, 2.65, 5.8});
	const F c = std::cos(.18), s = std::sin(.18);
	glasses.push_back({false, {11.4, 1.0 + 1e-6, 4.4}, std::hypot(.25, .4, .21), {.25, .4, .21}, {c, 0, -s}, {s, 0, c}, 1.49, .008, sigma(.96, .72, .36, .8), true});
}

// ---- meeting things ----
struct Meet { int what = 0, id = 0; F t = FAR; Vec n{}; }; // 1 face, 2 window, 3 round, 4 glass
struct Bank { std::vector<F> at, a0, b0, a1, b1; std::vector<int> id; } bank[3];
static bool ball(const Vec &c, F r, const Vec &o, const Vec &d, F &t0, F &t1) {
	const Vec q = add(o, c, -1);
	const F b = in(q, d), k = in(q, q) - r * r, h = b * b - k;
	if (h <= 0) return false;
	const F s = b > 0 ? -b - std::sqrt(h) : -b + std::sqrt(h); // the root without cancellation first
	t0 = std::min(s, k / s); t1 = std::max(s, k / s);
	return true;
}
static bool cube(const Glass &g, const Vec &o, const Vec &d, F &t0, F &t1, Vec &n0, Vec &n1) {
	t0 = -FAR; t1 = FAR;
	const Vec sides[3] = {g.ax, {0, 1, 0}, g.az};
	for (int k = 0; k < 6; k++) { // half spaces, one at a time
		const Vec n = mul(sides[k / 2], k % 2 ? 1 : -1);
		const F out = in(add(o, g.c, -1), n) - g.half[k / 2], v = in(d, n);
		if (v == 0) { if (out > 0) return false; continue; }
		const F t = -out / v;
		if (v < 0) { if (t > t0) t0 = t, n0 = n; } else if (t < t1) t1 = t, n1 = n;
	}
	return t0 < t1;
}
static bool through(const Glass &g, const Vec &o, const Vec &d, F &t0, F &t1, Vec &n0, Vec &n1) {
	if (!g.sphere) return cube(g, o, d, t0, t1, n0, n1);
	if (!ball(g.c, g.r, o, d, t0, t1)) return false;
	n0 = mul(add(add(o, d, t0), g.c, -1), 1 / g.r); n1 = mul(add(add(o, d, t1), g.c, -1), 1 / g.r);
	return true;
}
static Meet meet(const Vec &o, const Vec &d) {
	Meet m;
	for (int x = 0; x < 3; x++) {
		const Bank &b = bank[x];
		const int u = x == 0, v = x == 2 ? 1 : 2, n = b.at.size();
		const F inv = 1 / d[x], ox = o[x], ou = o[u], ov = o[v], du = d[u], dv = d[v];
		F best = m.t;
		static thread_local std::vector<F> ts(4096);
		F *t = ts.data();
		for (int i = 0; i < n; i++) {
			const F s = (b.at[i] - ox) * inv, p = ou + du * s, q = ov + dv * s;
			t[i] = s > 0 && p >= b.a0[i] && p <= b.a1[i] && q >= b.b0[i] && q <= b.b1[i] ? s : FAR;
		}
		for (int i = 0; i < n; i++) if (t[i] < best) { best = t[i]; m.what = 1; m.id = b.id[i]; }
		m.t = best;
	}
	if (m.what) { m.n = {}; m.n[faces[m.id].axis] = faces[m.id].sign; }
	for (int i = 0; i < (int)windows.size(); i++) {
		const Window &w = windows[i];
		const F s = (w.at - o[w.axis]) / d[w.axis];
		if (!(s > 0 && s < m.t)) continue;
		const F p = o[w.axis == 0] + d[w.axis == 0] * s, q = o[w.axis == 2 ? 1 : 2] + d[w.axis == 2 ? 1 : 2] * s;
		if (p > w.a0 && p < w.a1 && q > w.b0 && q < w.b1) { m.t = s; m.what = 2; m.id = i; m.n = {}; m.n[w.axis] = d[w.axis] > 0 ? -1 : 1; }
	}
	for (int i = 0; i < (int)rounds.size(); i++) {
		const Round &r = rounds[i];
		F t0, t1;
		if (r.sphere) {
			if (ball(r.c, r.r, o, d, t0, t1) && t0 > 0 && t0 < m.t) { m.t = t0; m.what = 3; m.id = i; m.n = mul(add(add(o, d, t0), r.c, -1), 1 / r.r); }
			continue;
		}
		const F y = o[1] - r.c[1], flat = std::hypot(d[0], d[2]);
		// Its lid, then its side.
		const F cap = ((d[1] < 0 ? r.half : -r.half) - y) / d[1], cx = o[0] + d[0] * cap - r.c[0], cz = o[2] + d[2] * cap - r.c[2];
		if (cap > 0 && cap < m.t && cx * cx + cz * cz < r.r * r.r) { m.t = cap; m.what = 3; m.id = i; m.n = {0, d[1] < 0 ? 1. : -1., 0}; }
		if (flat == 0) continue;
		const Vec o2{o[0], 0, o[2]}, d2{d[0] / flat, 0, d[2] / flat};
		if (ball({r.c[0], 0, r.c[2]}, r.r, o2, d2, t0, t1) && t0 > 0 && t0 / flat < m.t && std::fabs(y + d[1] * t0 / flat) < r.half) {
			m.t = t0 / flat; m.what = 3; m.id = i; m.n = mul(add(add(o2, d2, t0), {r.c[0], 0, r.c[2]}, -1), 1 / r.r);
		}
	}
	for (int i = 0; i < (int)glasses.size(); i++) {
		F t0, t1; Vec a, b;
		if (through(glasses[i], o, d, t0, t1, a, b) && t0 > 0 && t0 < m.t) { m.t = t0; m.what = 4; m.id = i; m.n = a; }
	}
	return m;
}

// Flat polished metal throws a sun as it is onto a small bright place, which a way back from afar would hardly
// ever meet. Those places are found here with rays from the metal, and count among what is worth a look.
static void thrown() {
	std::map<std::array<int, 5>, std::pair<Vec, Vec>> places; // boxes of the landings, by plane and by squares of 15 cm
	auto from = [&](const Vec &at, const Vec &up, const Vec &sun) {
		auto beyond = [&](Vec o, const Vec &d) { // what is met, with the panes left out
			Meet m = meet(o, d);
			for (int i = 0; i < 6 && m.what == 2; i++) { o = add(o, d, m.t + OFF); m = meet(o, d); }
			return std::pair(m, add(o, d, m.t));
		};
		if (in(sun, up) <= 0 || beyond(add(at, up, OFF), sun).first.what) return;
		const auto [m, p] = beyond(add(at, up, OFF), add(mul(up, 2 * in(sun, up)), sun, -1));
		if (m.what != 1 || skinOf[faces[m.id].skin].dead) return;
		const std::array<int, 5> key{faces[m.id].axis, int(std::floor(faces[m.id].at * 1e4)), int(std::floor(p[0] / .15)), int(std::floor(p[1] / .15)), int(std::floor(p[2] / .15))};
		auto &[lo, hi] = places.try_emplace(key, p, p).first->second;
		for (int x = 0; x < 3; x++) lo[x] = std::min(lo[x], p[x]), hi[x] = std::max(hi[x], p[x]);
	};
	const int N = 96;
	for (const Sun &q : suns) for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) {
		const F u = (i + .5) / N, v = (j + .5) / N;
		for (const Rect &f : faces) if (skinOf[f.skin].metal > .5 && skinOf[f.skin].a < .02) {
			Vec at, up{};
			at[f.axis] = f.at; up[f.axis] = f.sign;
			at[f.axis == 0] = f.a0 + (f.a1 - f.a0) * u; at[f.axis == 2 ? 1 : 2] = f.b0 + (f.b1 - f.b0) * v;
			from(at, up, q.to);
		}
		for (const Round &b : rounds) if (!b.sphere && skinOf[b.skin].a < .02 && std::hypot(u - .5, v - .5) < .5)
			from({b.c[0] + 2 * b.r * (u - .5), b.c[1] + b.half, b.c[2] + 2 * b.r * (v - .5)}, {0, 1, 0}, q.to);
	}
	for (const auto &[key, box] : places) aims.push_back({mul(add(box.first, box.second), .5), len(add(box.second, box.first, -1)) / 2 + .02});
}

// ---- walking back ----
typedef std::mt19937_64 Engine;
static F draw(Engine &e) { return (e() >> 11) * 0x1.0p-53; }
const int CLASSES = 7;
struct Sensor { std::string name; Rect r; bool eye = false; Vec to{}; int lobe = 0; };
std::vector<Sensor> sensors;
struct Weight { // what the way back to the sensor leaves of light, in three channels or by wavelength
	static const int L = 16;
	Vec c{1, 1, 1};
	int n = 0, step[L];
	F a[L];
	bool split = false; // one wavelength holds from the glass on; beyond it `c` starts anew
	void start(Engine &e) {
		n = waves ? L : 1;
		const int s = draw(e) * Colours::N;
		for (int i = 0; i < n; i++) step[i] = (s + i * Colours::N / n) % Colours::N, a[i] = 1;
	}
	void pass(const Vec &k) {
		c = by(c, k);
		for (int i = 0; i < n; i++) a[i] *= in(k, colours.up[step[i]]);
	}
	void grow(F k) { pass({k, k, k}); }
	void disperse(Engine &e) {
		if (waves) { if (n > 1) { const int k = draw(e) * n; step[0] = step[k]; a[0] = a[k]; n = 1; } return; }
		split = true; held = a[0]; c = {1, 1, 1};
	}
	F held = 1;
	int panes = 0; // those that the last stretch to a light goes through; they tint it by wavelength like all else
	Vec give(Vec light, Vec response = {1, 1, 1}) const {
		// Joining a coloured source to a coloured lobe multiplies two spectra.
		// Upsampling their RGB product would discard cross terms.
		if (!waves) light = by(light, response);
		if (!waves) for (int i = 0; i < panes; i++) light = by(light, paneColour);
		if (!waves && !split) return by(c, light);
		if (!waves) return mul(colours.down[step[0]], held * in(by(c, light), colours.up[step[0]]));
		Vec s{};
		for (int i = 0; i < n; i++) s = add(s, colours.down[step[i]], a[i] * std::pow(in(paneColour, colours.up[step[i]]), panes) * in(light, colours.up[step[i]]) * in(response, colours.up[step[i]]) / n);
		return s;
	}
	F size() const { F s = 0; for (int i = 0; i < n; i++) s += a[i]; return s / n; }
};
// Light by what it met first of all things opaque: a plain face by its normal (0-5: x-, x+, y-, y+, z-, z+), flat
// polished metal (6), a metal ball (7), a metal cylinder (8), or nothing yet (9). Record positive roots, maximum absolute
// root score and sum of absolute root scores per history and batch.
const int FIRSTS = 10;
// A path can make multiple light joins, including sixteen disc samples on
// polished material. Accumulate all contributions before counting a root.
struct Mode {
	F sum = 0, top = 0, absolute = 0, score = 0;
	long hits = 0, last = -1;
	void closeRoot() {
		absolute += std::abs(score);
		top = std::max(top, std::abs(score));
		hits += score > 0;
		score = 0;
	}
	void add(long path, F v) {
		if (last != path) { closeRoot(); last = path; }
		score += v;
		sum += v;
	}
};
struct Sum { std::vector<Vec> v; std::vector<Mode> modes; }; // by source and class
static F sheetBack(F c) { const F f = fresnel(c, 1.5); return 2 * f / (1 + f); }
struct Path {
	Engine &e;
	Sum &out;
	const std::string &mode;
	F scale = 1;
	Weight w;
	bool sheet = false, solid = false, broad = false, returned = false; // on the way from the sensor
	bool shut = false; // light of a lamp without shadows does not come this way
	bool chain = false; // glass since the last opaque surface
	int sun0, lamp0, sky0;
	long root = 0;
	int met = 9; // what the light meets first is what the way back met last
	void put(int source, int kind, const Vec &light, Vec response = {1, 1, 1}) {
		const Vec got = w.give(light, response);
		Vec &s = out.v[source * CLASSES + kind]; s = add(s, got, scale);
		if (const F y = lum(got) * scale; y != 0) out.modes[(source * CLASSES + kind) * FIRSTS + met].add(root, y);
	}
	int kind(bool sheets, bool d, bool g, bool glassFirst) const { return d ? (glassFirst ? 6 : 4) : g ? (glassFirst ? 5 : 3) : solid ? 2 : sheets ? 1 : 0; }

	// All ways to a far light over the panes alone, from `p` toward `d`; `goal` is the light's own way.
	void toSun(const Vec &p, const Vec &d, const Vec &goal, const Vec &keep, bool through, const std::function<void(const Vec &, bool)> &f) {
		const Meet m = meet(p, d);
		if (!m.what) { if (std::fabs(d[0] - goal[0]) + std::fabs(d[2] - goal[2]) < 1e-12) f(keep, through); return; }
		// Every admitted disc is above the horizon. Vertical pane reflections
		// preserve upward progress, so no light-dependent cutoff is needed.
		if (m.what != 2) return;
		const F r = sheetBack(std::fabs(in(d, m.n)));
		const Vec at = add(p, d, m.t);
		w.panes++;
		toSun(add(at, m.n, -OFF), d, goal, mul(keep, 1 - r), true, f);
		w.panes--;
		if (r > 0) { Vec b = d; const int x = windows[m.id].axis; b[x] = -b[x]; toSun(add(at, m.n, OFF), b, goal, mul(keep, r), true, f); }
	}
	// `parts`: points of the disc. A polished face needs many, or a single lucky one carries the mean.
	void suns4(const Vec &p, const Vec &n, int parts, const std::function<void(int, const Vec &, const Vec &, bool)> &f) {
		for (int s = 0; s < (int)suns.size(); s++) for (int part = 0; part < parts; part++) {
			const Sun &q = suns[s];
			const F r = q.sin * std::sqrt((part + draw(e)) / parts), a = 2 * pi * draw(e);
			const Vec to = turnTo(q.to, {r * std::cos(a), r * std::sin(a), std::sqrt(1 - r * r)});
			const Vec power = mul(q.L, pi * q.sin * q.sin / (parts * in(q.to, to))); // inverse projected-disc PDF
			for (int flip = 0; flip < 4; flip++) {
				Vec d = to;
				if (flip & 1) d[0] = -d[0];
				if (flip & 2) d[2] = -d[2];
				if (in(d, n) <= 0) continue;
				toSun(p, d, to, power, false, [&](const Vec &k, bool t) { f(s, d, k, t); });
			}
		}
	}
	// A lamp seen straight, or in up to two panes: from p to the image, unfolding it pane by pane.
	void toLamp(const Vec &p, const Lamp &l, const int *planes, int count, F whole, const Vec &keep, bool sheets, bool shutHere, int depth, const std::function<void(const Vec &, bool, bool)> &f) {
		Vec goal = l.at;
		for (int k = 0; k < count; k++) { const Window &w = windows[planes[k]]; goal[w.axis] = 2 * w.at - goal[w.axis]; }
		const Vec d = add(goal, p, -1);
		const F far = len(d);
		const Meet m = meet(p, mul(d, 1 / far));
		if (count == 0 && m.t >= far) {
			const F q = far / l.range, k = q >= 1 ? 0 : (1 - q * q * q * q) * (1 - q * q * q * q);
			f(mul(by(keep, l.I), k / (whole * whole)), sheets, shutHere);
			return;
		}
		if (m.what != 2 || depth > 6) return;
		const Window &w = windows[m.id];
		const F r = sheetBack(std::fabs(d[w.axis]) / far);
		const Vec at = add(p, d, m.t / far);
		if (count && w.axis == windows[planes[count - 1]].axis && w.at == windows[planes[count - 1]].at)
			toLamp(add(at, m.n, OFF), l, planes, count - 1, whole, mul(keep, r), true, shutHere, depth + 1, f);
		if (l.shadow) { this->w.panes++; toLamp(add(at, m.n, -OFF), l, planes, count, whole, mul(keep, 1 - r), true, true, depth + 1, f); this->w.panes--; }
	}
	std::vector<std::vector<int>> &ways() {
		static std::vector<std::vector<int>> all = [] {
			std::vector<int> planes;
			for (int i = 0; i < (int)windows.size(); i++) {
				bool had = false;
				for (int j : planes) had |= windows[j].axis == windows[i].axis && windows[j].at == windows[i].at;
				if (!had) planes.push_back(i);
			}
			std::vector<std::vector<int>> v;
			for (int a : planes) v.push_back({a});
			for (int a : planes) for (int b : planes) if (a != b) v.push_back({a, b});
			return v;
		}();
		return all;
	}
	void lamps3(const Vec &p, const Vec &n, const std::function<void(int, const Vec &, const Vec &, bool, bool)> &f) {
		auto &all = ways();
		for (int s = 0; s < (int)lamps.size(); s++) for (int turn = 0; turn < 2; turn++) {
			// Straight, and one of the images in place of all.
			const std::vector<int> none, &way = turn ? all[size_t(draw(e) * all.size())] : none;
			Vec goal = lamps[s].at;
			for (int k : way) goal[windows[k].axis] = 2 * windows[k].at - goal[windows[k].axis];
			const Vec d = add(goal, p, -1);
			const F far = len(d);
			if (in(d, n) <= 0) continue;
			const F k = turn ? all.size() : 1;
			toLamp(p, lamps[s], way.data(), way.size(), far, {k, k, k}, false, false, 0, [&](const Vec &v, bool t, bool closed) { f(s, mul(d, 1 / far), v, t, closed); });
		}
	}
	// Under a block. What enters its side cannot leave its bottom (n^2 > 2), and what enters its top
	// leaves it as it came, but for mirror turns in its sides and in panes: half of the draws look there.
	Vec below(const Glass &g, const Vec &n, F &density) {
		std::vector<std::pair<Vec, F>> ways;
		for (const Sun &q : suns) for (int k = 0; k < 16; k++) {
			Vec d = q.to;
			if (k & 1) d[0] = -d[0];
			if (k & 2) d[2] = -d[2];
			if (k & 4) d = add(d, g.ax, -2 * in(d, g.ax));
			if (k & 8) d = add(d, g.az, -2 * in(d, g.az));
			ways.push_back({d, 1.02 * q.sin});
		}
		Vec d;
		if (draw(e) < .5) {
			const F r = draw(e), a = 2 * pi * draw(e);
			d = turnTo(n, {std::sqrt(r) * std::cos(a), std::sqrt(r) * std::sin(a), std::sqrt(1 - r)});
		} else {
			const auto &[c, s] = ways[size_t(draw(e) * ways.size())];
			const F r = s * std::sqrt(draw(e)), a = 2 * pi * draw(e);
			d = turnTo(c, {r * std::cos(a), r * std::sin(a), std::sqrt(1 - r * r)});
		}
		density = .5 * std::max(0., in(d, n)) / pi;
		for (const auto &[c, s] : ways) { const F k = in(d, c); if (k > 0 && 1 - k * k < s * s) density += .5 * k / (pi * s * s) / ways.size(); }
		return d;
	}
	struct Spot { Vec d; F w, share; }; // a direction, how far about it to look, and how often
	// Where polished metal shows a sun to `p`. Only where to look: a spot that is missed or hidden costs time, not truth.
	static void shown(const Vec &p, const Vec &n, std::vector<Spot> &spots) {
		const F wide = .02, tight = .0065; // the disc of the sun and the spread of the normals
		// `at` is the place on the metal, `up` its normal. Most looks go where it is seen and the sun reaches it.
		auto take = [&](const Vec &to, F w, const Vec &at, const Vec &up, const Vec &sun) {
			if (in(to, n) <= -.02) return;
			const Vec way = add(at, p, -1);
			const Meet m = meet(p, norm(way));
			const bool seen = in(norm(way), n) > 0 && m.t > len(way) - 1e-5 && meet(add(at, up, 1e-6), sun).what % 2 == 0;
			const F share = seen ? 1 : .02;
			for (; ; w = std::max(3 * w, wide * 1e-3)) { spots.push_back({to, std::min(w, wide), share}); if (w >= wide) break; }
		};
		for (const Sun &sun : suns) {
			for (const Rect &f : faces) {
				const Skin &k = skinOf[f.skin];
				if (k.metal < .5 || k.a > .02) continue;
				Vec d = sun.to;
				if (d[f.axis] * f.sign <= 0) continue;
				d[f.axis] = -d[f.axis];
				const F t = (f.at - p[f.axis]) / d[f.axis], far = .02 * t + 1e-3;
				const int u = f.axis == 0, v = f.axis == 2 ? 1 : 2;
				if (t > 0 && p[u] + d[u] * t > f.a0 - far && p[u] + d[u] * t < f.a1 + far && p[v] + d[v] * t > f.b0 - far && p[v] + d[v] * t < f.b1 + far) {
					Vec at, up{};
					at[f.axis] = f.at; up[f.axis] = f.sign;
					at[u] = std::clamp(p[u] + d[u] * t, f.a0 + 1e-4, f.a1 - 1e-4); at[v] = std::clamp(p[v] + d[v] * t, f.b0 + 1e-4, f.b1 - 1e-4);
					take(d, tight, at, up, sun.to);
				}
			}
			for (const Round &b : rounds) {
				if (skinOf[b.skin].a > .02) continue;
				const Vec q = add(p, b.c, -1);
				if (b.sphere) {
					Vec m = norm(add(norm(q), sun.to));
					for (int i = 0; i < 60; i++) m = norm(add(m, norm(add(norm(add(q, m, -b.r)), sun.to))));
					const Vec to = add(mul(m, b.r), q, -1);
					const F far = len(to), c = in(sun.to, m);
					if (c > 0) take(norm(to), tight / (1 + 2 * far / (b.r * std::max(c, .05))), add(b.c, m, b.r), m, sun.to);
					continue;
				}
				// The lid, then the side, where light keeps its fall.
				Vec d = sun.to; d[1] = -d[1];
				const F t = (b.half - q[1]) / d[1];
				if (t > 0 && std::hypot(q[0] + d[0] * t, q[2] + d[2] * t) < b.r + .02 * t + 1e-3) take(d, tight, add(p, d, t), {0, 1, 0}, sun.to);
				const F flat = std::hypot(sun.to[0], sun.to[2]);
				const Vec s2{sun.to[0] / flat, 0, sun.to[2] / flat}, q2{q[0], 0, q[2]};
				if (len(q2) <= b.r) continue;
				Vec m = norm(add(norm(q2), s2));
				for (int i = 0; i < 60; i++) m = norm(add(m, norm(add(norm(add(q2, m, -b.r)), s2))));
				Vec to = add(mul(m, b.r), q2, -1);
				const F far = len(to), c = in(s2, m);
				to[1] = sun.to[1] / flat * far;
				if (c > 0 && std::fabs(q[1] + to[1]) < b.half + .05) take(norm(to), tight / (1 + 2 * far / (b.r * std::max(c, .05))), add(p, to), m, sun.to);
			}
		}
	}
	// A way out of a matte place, with its share of looks at the glass and metal.
	Vec look(const Vec &p, const Vec &n, F share, F &density) {
		if (mode == "glass" && n[1] > .5) for (const Glass &g : glasses) if (!g.sphere && len(add(p, g.c, -1)) < g.r) return below(g, n, density);
		F omega[MOST], total = 0;
		const int k = aims.size();
		for (int i = 0; i < k; i++) {
			const Vec q = add(aims[i].c, p, -1);
			const F dd = in(q, q), rr = aims[i].r * aims[i].r;
			omega[i] = dd <= rr * 1.0001 || in(q, n) < -aims[i].r ? 0 : 1 - std::sqrt(1 - rr / dd);
			total += std::sqrt(omega[i]);
		}
		if (total == 0) share = 0;
		// Polished metal shows a sun in one small spot. The spots are worked out, and looked at often; and a
		// polished face square to the axes may show it after a pane has turned it, so all turns get some looks.
		const F narrow = .02, glance = mode == "day" ? .05 : 0;
		auto turned = [&](int k) { Vec c = suns[k / 8].to; for (int x = 0; x < 3; x++) if (k >> x & 1) c[x] = -c[x]; return c; };
		const int turns = 8 * suns.size();
		static thread_local std::vector<Spot> spots;
		spots.clear();
		if (mode == "day") shown(p, n, spots);
		F all = 0;
		for (const Spot &q : spots) all += q.share;
		const F often = std::min(.3, .3 * all), rest = 1 - glance - often;
		auto whole = [&](const Vec &d) {
			F sum = rest * mixed(p, n, d, omega, k, total, share);
			if (glance > 0) sum += glance * glances(d, turned, turns, narrow);
			for (const Spot &q : spots) { const F c = in(d, q.d); if (c > 0 && len(add(d, q.d, -c)) < q.w) sum += often * q.share / all * c / (pi * q.w * q.w); }
			return sum;
		};
		if (const F way = draw(e); way < glance + often) {
			Spot q{{}, narrow, 0};
			if (way < glance) q.d = turned(draw(e) * turns);
			else { F u = draw(e) * all; size_t i = 0; while (i + 1 < spots.size() && u >= spots[i].share) u -= spots[i++].share; q = spots[i]; }
			const F r = q.w * std::sqrt(draw(e)), a = 2 * pi * draw(e);
			const Vec d = turnTo(q.d, {r * std::cos(a), r * std::sin(a), std::sqrt(1 - r * r)});
			density = whole(d);
			return d;
		}
		Vec d;
		F u = draw(e);
		if (u >= share) {
			const F r = draw(e), a = 2 * pi * draw(e);
			d = turnTo(n, {std::sqrt(r) * std::cos(a), std::sqrt(r) * std::sin(a), std::sqrt(1 - r)});
		} else {
			u = u / share * total;
			int i = 0;
			while (i + 1 < k && u >= std::sqrt(omega[i])) u -= std::sqrt(omega[i++]);
			while (omega[i] == 0) i--;
			const F z = 1 - omega[i] * draw(e), a = 2 * pi * draw(e), s = std::sqrt(std::max(0., 1 - z * z));
			d = turnTo(norm(add(aims[i].c, p, -1)), {s * std::cos(a), s * std::sin(a), z});
		}
		density = whole(d);
		return d;
	}
	template <class T> static F glances(const Vec &d, const T &turned, int turns, F narrow) {
		F sum = 0;
		for (int i = 0; i < turns; i++) { const F c = in(d, turned(i)); if (c > 0 && 1 - c * c < narrow * narrow) sum += c / (pi * narrow * narrow) / turns; }
		return sum;
	}
	static F mixed(const Vec &p, const Vec &n, const Vec &d, const F *omega, int k, F total, F share) {
		F density = (1 - share) * std::max(0., in(d, n)) / pi;
		if (share > 0) for (int i = 0; i < k; i++) if (omega[i] > 0) {
			const Vec q = add(aims[i].c, p, -1);
			if (in(d, q) / len(q) >= 1 - omega[i]) density += share * std::sqrt(omega[i]) / total / (2 * pi * omega[i]);
		}
		return density;
	}
	int inside = -1;
	// `s` null: the sensor counts all light by its cosine. Else light that leaves toward `o` by `lobe`.
	bool vertex(const Vec &p0, const Vec &n, const Skin *s, const Vec &o, int lobe, bool first, F share) {
		const Vec p = add(p0, n, OFF);
		// In the frame of the surface.
		auto local = [&](const Vec &d) { const Vec x = turnTo(n, {1, 0, 0}), y = turnTo(n, {0, 1, 0}); return Vec{in(d, x), in(d, y), in(d, n)}; };
		const Vec ol = s ? local(o) : Vec{0, 0, 1};
		auto parts = [&](const Vec &d, Vec &m, Vec &g) {
			const F c = in(d, n);
			m = !s ? Vec{c, c, c} : lobe == 2 ? Vec{} : mul(s->base, matte(*s, ol[2], c) * c);
			g = !s || lobe == 1 ? Vec{} : mul(gloss(*s, ol, local(d)), c);
		};
		if (glued) for (int i = 0; i < (int)glasses.size(); i++) if (glasses[i].rests && n[1] > .5) {
			const Vec q = add(p, glasses[i].c, -1);
			if (std::fabs(in(q, glasses[i].ax)) < glasses[i].half[0] && std::fabs(in(q, glasses[i].az)) < glasses[i].half[2] && std::fabs(q[1] + glasses[i].half[1]) < 1e-5) inside = i;
		}
		if (inside < 0 && mode != "glass") {
			auto join = [&](int source, const Vec &d, const Vec &light, bool t, bool closed, bool lamp) {
				Vec m, g;
				parts(d, m, g);
				if (first) { // the sensor itself, not a place on the way
					if (!(lamp && closed && !lamps[source - lamp0].shadow)) put(source, t ? 1 : 0, light, add(m, g));
					return;
				}
				const bool open = lamp && !lamps[source - lamp0].shadow;
				if (!(open && closed)) put(source, 4, light, m);
				if (!(open && (closed || shut))) put(source, returned ? 4 : 3, light, g);
			};
			if (mode == "day") suns4(p, n, s && s->a < .02 ? 16 : 1, [&](int i, const Vec &d, const Vec &l, bool t) { join(sun0 + i, d, l, t, false, false); });
			else lamps3(p, n, [&](int i, const Vec &d, const Vec &l, bool t, bool c) { join(lamp0 + i, d, l, t, c, true); });
		}
		// Go on by one lobe.
		if (s && lobe == 2 && s->eta == 0) return false; // no gloss to look at
		Vec keep;
		F pick = 0;
		if (s && lobe == 2) pick = 1;
		else if (s && lobe == 0 && s->eta > 0) { const F a = lum(schlick(s->f0, ol[2])), b = lum(s->base); pick = b == 0 ? 1 : std::clamp(a / (a + b), .15, .85); }
		if (draw(e) < pick) {
			const F u = draw(e), h2 = (1 - u) / (1 + (s->a * s->a - 1) * u), a = 2 * pi * draw(e), h = std::sqrt(h2), sh = std::sqrt(1 - h2);
			const Vec hl{sh * std::cos(a), sh * std::sin(a), h};
			const F oh = in(ol, hl);
			const Vec il = add(mul(hl, 2 * oh), ol, -1);
			if (oh <= 0 || il[2] <= 0) return false;
			// f cos / density, where the density of the way is D h / (4 oh)
			const F f = fresnel(oh, s->eta);
			keep = mul(s->metal == 0 ? Vec{f, f, f} : schlick(s->f0, oh), visible(ol[2], il[2], s->a) * il[2] * 4 * oh / h / pick);
			way = turnTo(n, il);
			if (!first) broad = true;
		} else {
			F density;
			way = look(p, n, share, density);
			if (!(in(way, n) > 0) || !(density > 0)) return false;
			Vec m, g;
			const int was = lobe;
			lobe = s ? 1 : 0;
			parts(way, m, g);
			lobe = was;
			keep = mul(m, 1 / density / (1 - pick));
			if (!first) { returned = true; shut = false; }
		}
		chain = false;
		if (first && inside >= 0) { // a sensor in glass meets n^2 of the radiance outside
			const Glass &g = glasses[inside];
			solid = true;
			if (g.cauchy > 0) w.disperse(e);
			const F um = Colours::nm(w.step[0]) / 1000, r = g.cauchy > 0 ? g.n + g.cauchy / um / um : g.n;
			w.grow(r * r);
			if (g.cauchy > 0 && !waves) w.held *= r * r, w.c = {1, 1, 1};
		}
		w.pass(keep);
		at = p;
		return true;
	}
	Vec at{}, way{};
	void leave(const Vec &d) {
		// Out of the house: the sky, and the discs that only glass can show.
		const bool any = returned || broad;
		if (mode != "lamps") for (int i = 0; i < (int)skies.size(); i++) {
			const Sky &s = skies[i];
			const F y = std::acos(std::clamp(d[1], -1., 1.)) / pi * s.ny;
			F x = std::atan2(d[2], d[0]) / (2 * pi);
			if (x < 0) x += 1;
			const Vec &L = s.L[std::min<int>(y, s.ny - 1) * s.nx + std::min<int>(x * s.nx, s.nx - 1)];
			if (mode == "day" && lum(L) > 0) put(sky0 + i, kind(sheet, returned, broad, any && chain), L);
		}
		if (mode == "glass" && solid && !any) for (int i = 0; i < (int)suns.size(); i++) {
			const F c = in(d, suns[i].to);
			if (c > 0 && 1 - c * c < suns[i].sin * suns[i].sin) put(sun0 + i, 2, suns[i].L);
		}
	}
	void meets(const Meet &m, const Skin &s) {
		if (m.what == 3) met = rounds[m.id].sphere ? 7 : 8;
		else if (s.metal > .5) met = 6;
		else for (int x = 0; x < 3; x++) if (std::fabs(m.n[x]) > .5) met = 2 * x + (m.n[x] > 0);
	}
	void run() {
		for (int turn = 0; turn < 4000; turn++) {
			if (inside >= 0) {
				const Glass &g = glasses[inside];
				const F um = Colours::nm(w.step[0]) / 1000, n = g.cauchy > 0 ? g.n + g.cauchy / um / um : g.n;
				if (g.cauchy > 0) w.disperse(e);
				F t0, t1; Vec a, b;
				if (!through(g, at, way, t0, t1, a, b)) return;
				w.pass({std::exp(-g.k[0] * t1), std::exp(-g.k[1] * t1), std::exp(-g.k[2] * t1)});
				if (!(w.size() > 1e-14)) return;
				const Vec p = add(at, way, t1);
				if (glued && g.rests && b[1] < -.5) { // the light came up from what it stands on
					if (mode == "glass") return;
					const Vec o = mul(way, -1);
					const Meet m = meet({p[0], p[1] + 1e-7, p[2]}, {0, -1, 0});
					inside = -1;
					if (m.what == 1) meets(m, skinOf[faces[m.id].skin]);
					if (m.what != 1 || !vertex({p[0], p[1] + 1e-7 - m.t, p[2]}, m.n, &skinOf[faces[m.id].skin], o, 0, false, .15)) return;
					continue;
				}
				const F c = in(way, b);
				if (draw(e) < fresnel(c, 1 / n)) { way = add(way, b, -2 * c); at = add(p, b, -1e-12); continue; }
				const F q = std::sqrt(1 - n * n * (1 - c * c));
				way = norm(add(mul(way, n), b, q - n * c));
				at = add(p, b, OFF);
				inside = -1;
				continue;
			}
			const Meet m = meet(at, way);
			if (!m.what) return leave(way);
			const Vec p = add(at, way, m.t);
			const F c = -in(way, m.n);
			if (m.what == 2) {
				sheet = true;
				if (draw(e) < sheetBack(c)) { way[windows[m.id].axis] *= -1; at = add(p, m.n, OFF); }
				else { w.pass(paneColour); shut = true; at = add(p, m.n, -OFF); }
				continue;
			}
			if (m.what == 4) {
				const Glass &g = glasses[m.id];
				solid = chain = shut = true;
				if (g.cauchy > 0) w.disperse(e);
				const F um = Colours::nm(w.step[0]) / 1000, n = g.cauchy > 0 ? g.n + g.cauchy / um / um : g.n;
				if (draw(e) < fresnel(c, n)) { way = add(way, m.n, 2 * c); at = add(p, m.n, OFF); continue; }
				way = norm(add(mul(way, 1 / n), m.n, c / n - std::sqrt(1 - (1 - c * c) / n / n)));
				at = p; inside = m.id;
				continue;
			}
			const Skin &s = skinOf[m.what == 1 ? faces[m.id].skin : rounds[m.id].skin];
			if (s.dead || c <= 0 || mode == "glass") return;
			meets(m, s);
			if (!vertex(p, m.n, &s, mul(way, -1), 0, false, .15)) return;
			const F size = w.size();
			if (!(size > 0)) return;
			if (size < .3) { const F stay = std::max(size / .3, .03); if (draw(e) >= stay) return; w.grow(1 / stay); }
		}
	}
};

int main(int argc, char **argv) {
	if (argc < 7) { std::cerr << "reverse <room> <day|lamps|glass> <paths> <batches> <seed> <out> sensors=<file>\n"; return 1; }
	const std::string room = argv[1], mode = argv[2], out = argv[6];
	const long paths = std::stod(argv[3]);
	const int batches = std::stoi(argv[4]);
	const uint64_t seed = std::stoull(argv[5]);
	int threads = 8;
	std::string only, list;
	F share = mode == "glass" ? .95 : .35;
	for (int i = 7; i < argc; i++) {
		const std::string a = argv[i], k = a.substr(0, a.find('=')), v = a.substr(a.find('=') + 1);
		if (k == "contact") glued = v == "glued";
		if (k == "colour") waves = v == "waves";
		if (k == "only") only = v;
		if (k == "threads") threads = std::stoi(v);
		if (k == "sensors") list = v;
	}
	std::ifstream in_("inputs/" + room + ".txt");
	std::string line, word;
	while (std::getline(in_, line)) {
		std::istringstream s(line);
		std::string id;
		s >> word;
		if (word == "material") {
			Skin k; F rough;
			s >> id >> k.rho[0] >> k.rho[1] >> k.rho[2] >> k.f0[0] >> k.f0[1] >> k.f0[2] >> rough >> k.metal;
			finish(k, rough); skins[id] = k;
		} else if (word == "sheet") s >> paneColour[0] >> paneColour[1] >> paneColour[2];
		else if (word == "distant") {
			Sun q; F r;
			s >> q.id >> q.to[0] >> q.to[1] >> q.to[2] >> r >> q.L[0] >> q.L[1] >> q.L[2];
			q.to = norm(q.to); q.sin = std::sin(r);
			if (!(q.to[1] > q.sin && q.sin > 0)) { std::cerr << "disc must be above horizon\n"; return 1; }
			// G3 uses a constant radiance across the cone, including glass escapes.
			const F half = std::sin(r / 2);
			q.L = mul(q.L, 1 / (4 * pi * half * half));
			suns.push_back(q);
		} else if (word == "point") { Lamp l; s >> l.id >> l.at[0] >> l.at[1] >> l.at[2] >> l.I[0] >> l.I[1] >> l.I[2] >> l.range >> l.shadow; lamps.push_back(l); }
		else if (word == "sky") {
			Sky k; s >> k.id >> k.nx >> k.ny;
			for (int j = 0; j < k.ny; j++) {
				std::getline(in_, line);
				std::istringstream row(line);
				for (int i = 0; i < k.nx; i++) { Vec c{}; if (line != "0") row >> c[0] >> c[1] >> c[2]; k.L.push_back(c); }
			}
			skies.push_back(k);
		}
	}
	if (room == "gallery") gallery(); else if (room == "hall") hall(); else east();
	for (const Round &r : rounds) aims.push_back({r.c, r.sphere ? r.r : std::hypot(r.r, r.half)});
	if (mode == "glass") aims.clear();
	for (const Glass &g : glasses) aims.push_back({g.c, g.r});
	{ // their images in each plane of panes
		std::vector<std::pair<int, F>> planes;
		for (const Window &w : windows) if (std::find(planes.begin(), planes.end(), std::pair<int, F>(w.axis, w.at)) == planes.end()) planes.push_back({w.axis, w.at});
		const auto own = aims;
		for (auto [x, at] : planes) for (Aim a : own) { a.c[x] = 2 * at - a.c[x]; aims.push_back(a); }
	}
	for (int i = 0; i < (int)faces.size(); i++) {
		const Rect &r = faces[i];
		Bank &b = bank[r.axis];
		b.at.push_back(r.at); b.a0.push_back(r.a0); b.b0.push_back(r.b0); b.a1.push_back(r.a1); b.b1.push_back(r.b1); b.id.push_back(i);
	}
	if (mode == "day") thrown();
	if (getenv("AIMS")) std::cerr << aims.size() << " aims\n";
	if (aims.size() > MOST) { std::cerr << "too many places to look at: " << aims.size() << '\n'; return 1; }
	if (mode == "audit") {
		Vec o, d;
		while (scanf("%lf %lf %lf %lf %lf %lf", &o[0], &o[1], &o[2], &d[0], &d[1], &d[2]) == 6) {
			const Meet m = meet(o, d);
			const Skin *s = m.what == 1 ? &skinOf[faces[m.id].skin] : m.what == 3 ? &skinOf[rounds[m.id].skin] : nullptr;
			const int what = m.what == 4 ? 3 : m.what;
			// A face met from behind means that the ray began in something.
			bool within = m.what == 1 && in(d, m.n) > 0;
			for (const Glass &g : glasses) { F a, b; Vec p, q; within |= through(g, o, d, a, b, p, q) && a < 0 && b > 0; }
			for (const Round &r : rounds) { const Vec q = add(o, r.c, -1); within |= r.sphere ? len(q) < r.r : std::fabs(q[1]) < r.half && std::hypot(q[0], q[2]) < r.r; }
			printf("%d %.12g %.9g %.9g %.9g %.9g %.9g %d\n", what, what ? m.t : -1, m.n[0], m.n[1], m.n[2], s ? s->rho[1] : m.what == 2 ? -2. : -3., s ? s->f0[1] : 0., within);
		}
		return 0;
	}
	std::ifstream rows(list);
	while (std::getline(rows, line)) {
		if (line.empty() || line[0] == '#') continue;
		std::istringstream s(line);
		Sensor q; F a0, b0, a1, b1;
		s >> q.name >> q.r.axis >> q.r.sign >> q.r.at >> a0 >> b0 >> a1 >> b1;
		q.r.a0 = a0; q.r.b0 = b0; q.r.a1 = a1; q.r.b1 = b1;
		q.eye = bool(s >> q.to[0] >> q.to[1] >> q.to[2]);
		if (!only.empty() && q.name != only) continue;
		if (q.eye) { q.lobe = 1; sensors.push_back(q); sensors.back().name += ".matte"; q.lobe = 2; q.name += ".gloss"; }
		sensors.push_back(q);
	}
	std::vector<std::string> ids;
	const int sun0 = 0, lamp0 = suns.size(), sky0 = lamp0 + lamps.size(), count = sky0 + skies.size();
	for (auto &s : suns) ids.push_back(s.id);
	for (auto &s : lamps) ids.push_back(s.id);
	for (auto &s : skies) ids.push_back(s.id);
	std::vector<std::ofstream> logs, modes;
	for (int i = 0; i < count; i++) {
		const bool lamp = i >= lamp0 && i < sky0, sky = i >= sky0;
		logs.emplace_back(); modes.emplace_back();
		if ((mode == "lamps") == lamp && !(mode == "glass" && sky)) { logs.back().open(out + "." + ids[i] + ".batches"); logs.back().precision(12); modes.back().open(out + "." + ids[i] + ".modes"); modes.back().precision(12); }
	}
	std::mutex gate;
	std::atomic<int> next{0};
	std::vector<std::thread> team;
	const int jobs = batches * sensors.size();
	for (int t = 0; t < threads; t++) team.emplace_back([&] {
		for (int job; (job = next++) < jobs;) {
			const int b = job / sensors.size();
			const Sensor &q = sensors[job % sensors.size()];
			std::seed_seq mix{uint32_t(seed), uint32_t(b), uint32_t(job % sensors.size()), uint32_t(mode[0]), 0x5e25u};
			Engine e(mix);
			Sum sum{std::vector<Vec>(count * CLASSES), std::vector<Mode>(count * CLASSES * FIRSTS)};
			const F area = (q.r.a1 - q.r.a0) * (q.r.b1 - q.r.b0);
			Vec n{};
			n[q.r.axis] = q.r.sign;
			for (long i = 0; i < paths; i++) {
				Path path{e, sum, mode};
				path.root = i; path.scale = area / paths; path.sun0 = sun0; path.lamp0 = lamp0; path.sky0 = sky0;
				path.w.start(e);
				Vec p;
				p[q.r.axis] = q.r.at;
				p[q.r.axis == 0] = q.r.a0 + (q.r.a1 - q.r.a0) * draw(e);
				p[q.r.axis == 2 ? 1 : 2] = q.r.b0 + (q.r.b1 - q.r.b0) * draw(e);
				const Skin *s = nullptr;
				Vec o{};
				if (q.eye) {
					Vec d = add(q.to, p, -1);
					const F far = len(d);
					o = mul(d, 1 / far);
					if (in(o, n) <= 0 || meet(add(p, n, OFF), o).t < far) continue;
					const Meet m = meet(add(p, n, 1e-6), mul(n, -1));
					s = &skinOf[faces[m.id].skin];
				}
				if (path.vertex(p, n, s, o, q.lobe, true, share)) path.run();
			}
			std::lock_guard<std::mutex> hold(gate);
			for (int i = 0; i < count; i++) if (logs[i].is_open()) {
				logs[i] << b << ' ' << q.name;
				for (int c = 0; c < CLASSES; c++) for (int k = 0; k < 3; k++) logs[i] << ' ' << sum.v[i * CLASSES + c][k];
				logs[i] << '\n';
				for (int k = 0; k < CLASSES * FIRSTS; k++) {
					Mode &m = sum.modes[i * CLASSES * FIRSTS + k];
					m.closeRoot();
					if (!m.absolute) continue;
					modes[i] << b << ' ' << q.name << ' ' << k / FIRSTS << ' ' << k % FIRSTS << ' ' << m.sum << ' ' << m.hits << ' ' << m.top << ' ' << m.absolute << '\n';
				}
			}
		}
	});
	for (auto &t : team) t.join();
}
