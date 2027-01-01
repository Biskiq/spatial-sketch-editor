// Reverse reference: paths from the sensors back to the lights, in FP64. Rooms are one-sided
// rectangles, lights are joined to by images in the panes, gloss is drawn from the normals of the
// microfacets. No code is shared with `forward.cpp` or production; inputs/<room>.txt is.
//
//   clang++ -O3 -std=c++20 -mcpu=native reverse.cpp -o reverse
//   ./reverse <room> <day|lamps|glass> <paths per sensor and batch> <batches> <seed> <out prefix>
//             sensors=<file> [contact=glued] [colour=waves] [only=<sensor>] [threads=N]
//
// `day` leaves out what a sun or moon sends through a glass body before anything opaque (classes 2,
// 5, 6 there): a chance meeting with a disc that small never ends. `glass` finds those three. From every
// place that is not polished it joins the disc through the glass: the directions that the block and the
// orb send to the disc are worked out from Snell's law and looked at often, within one density that also
// covers all others. Values are flux on the sensor, by the classes of `forward.cpp`.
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
static F lobeOdds(const Skin &s, const Vec &o, const Vec &i) { // density of `i` under the visible normals of `o`
	if (o[2] <= 0 || i[2] <= 0) return 0;
	const Vec h = norm(add(o, i));
	return in(o, h) > 0 ? facets(h[2], s.a) / (2 * (o[2] + tail(o[2], s.a))) : 0;
}
const F POLISHED = .02;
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
const int FINE = 10;
// One way through a body: the panes that turn the light after it, first to last; the turns within (faces of a block as
// bits, or how often in a ball, -1 off its front); and what panes turn before it (1: x, 2: z).
struct Way { std::vector<int> turn; int within = 0, after = 0; bool operator==(const Way &) const = default; };
struct Ways { int body; std::vector<std::pair<Way, F>> ways; F of(const Way &w) const { for (const auto &[x, k] : ways) if (x == w) return k; return 0; } };
struct Bright { int axis, sign; F at, a0, b0, a1, b1, power = 1; std::vector<F> odds{}; // of its FINE x FINE parts, or alike
	int sun = -1; std::vector<Ways> ways{};
	int part(F x, F y) const { return std::clamp(int((x - a0) / (a1 - a0) * FINE), 0, FINE - 1) + FINE * std::clamp(int((y - b0) / (b1 - b0) * FINE), 0, FINE - 1); }
}; // a flat place that sends much light: by its front only, or both (0)
std::vector<Bright> brights;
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

static F sheetBack(F c);
static const std::vector<int> &planes() { // one window for each plane of panes
	static const std::vector<int> all = [] {
		std::vector<int> v;
		for (int i = 0; i < (int)windows.size(); i++) {
			bool had = false;
			for (int j : v) had |= windows[j].axis == windows[i].axis && windows[j].at == windows[i].at;
			if (!had) v.push_back(i);
		}
		return v;
	}();
	return all;
}
static int planeOf(int window) { for (int i = 0; i < (int)planes().size(); i++) { const Window &w = windows[planes()[i]]; if (w.axis == windows[window].axis && w.at == windows[window].at) return i; } return -1; }
// Where light first lands flat and strong: the patches of a sun through the windows, or through glass in `glass`;
// what a lamp close by lights; and the windows themselves. All of it only tells where to look.
static void landings(const std::string &mode) {
	struct Hit { Vec p; F k; int body; Way way; };
	struct Place { Vec lo, hi; std::vector<Hit> hits; };
	std::map<std::array<int, 6>, Place> places;
	const F wide = mode == "glass" ? .3 : 1;
	struct Ray { Vec o, d; F k = 1; int inside = -1, body = -1, order = -1, steps = 0; Way way{}; Vec in{}; };
	auto land = [&](const Ray &first, int sun) {
		std::vector<Ray> open{first};
		while (!open.empty()) {
			Ray x = open.back(); open.pop_back();
			if (x.k < .002 || x.steps++ > 24) continue;
			if (x.inside >= 0) {
				const Glass &g = glasses[x.inside];
				F t0, t1; Vec a, b;
				if (!through(g, x.o, x.d, t0, t1, a, b)) continue;
				const F n = g.n + g.cauchy / .3025, c = in(x.d, b), q2 = 1 - n * n * (1 - c * c), r = q2 > 0 ? fresnel(c, 1 / n) : 1;
				if (g.rests && glued && b[1] < -.5) continue;
				x.o = add(x.o, x.d, t1);
				if (q2 > 0) { Ray y = x; y.k *= 1 - r; y.d = norm(add(mul(x.d, n), b, std::sqrt(q2) - n * c)); y.o = add(x.o, b, OFF); y.inside = -1; open.push_back(y); }
				x.k *= r; x.order++; x.d = add(x.d, b, -2 * c); x.o = add(x.o, b, -1e-12);
				open.push_back(x);
				continue;
			}
			const Meet m = meet(x.o, x.d);
			const Vec p = add(x.o, x.d, m.t);
			if (m.what == 2) {
				const F r = sheetBack(std::fabs(in(x.d, m.n)));
				if (x.body >= 0 && x.way.turn.size() < 4) { Ray y = x; y.k *= r; const int a = windows[m.id].axis; y.d[a] = -y.d[a]; y.o = add(p, m.n, OFF); y.way.turn.push_back(planes()[planeOf(m.id)]); open.push_back(y); x.k *= 1 - r; }
				x.o = add(p, x.d, OFF); open.push_back(x);
				continue;
			}
			if (m.what == 4) {
				if (mode != "glass" || x.body >= 0) continue;
				const Glass &g = glasses[m.id];
				const F n = g.n + g.cauchy / .3025, c = -in(x.d, m.n), r = fresnel(c, n);
				x.body = m.id; x.in = x.d;
				Ray y = x; y.k *= r; y.d = add(x.d, m.n, 2 * c); y.o = add(p, m.n, OFF); open.push_back(y);
				x.k *= 1 - r; x.order = 0; x.inside = m.id; x.o = p;
				x.d = norm(add(mul(x.d, 1 / n), m.n, c / n - std::sqrt(1 - (1 - c * c) / n / n)));
				open.push_back(x);
				continue;
			}
			if (m.what != 1 || skinOf[faces[m.id].skin].dead || (x.body >= 0) != (mode == "glass")) continue;
			if (x.body >= 0) {
				Vec d = x.d;
				for (int i : x.way.turn) d[windows[i].axis] *= -1;
				const Glass &g = glasses[x.body]; const Vec axes[3] = {g.ax, {0, 1, 0}, g.az};
				if (g.sphere) x.way.within = x.order;
				else for (int a = 0; a < 3; a++) if (in(d, axes[a]) * in(x.in, axes[a]) < 0) x.way.within |= 1 << a;
			}
			const Rect &f = faces[m.id];
			const int u = f.axis == 0, v = f.axis == 2 ? 1 : 2;
			Place &q = places.try_emplace({f.axis, f.sign, int(std::lround(f.at * 1e4)), int(std::floor(p[u] / wide)), int(std::floor(p[v] / wide)), sun}, Place{p, p, {}}).first->second;
			for (int a = 0; a < 3; a++) q.lo[a] = std::min(q.lo[a], p[a]), q.hi[a] = std::max(q.hi[a], p[a]);
			q.hits.push_back({p, x.k, x.body, x.way});
		}
	};
	// The share of a sun that reaches `p` over the panes when seen toward `d`, the sun itself being at `goal`.
	std::function<F(Vec, Vec, const Vec &, int)> reaches = [&](Vec p, Vec d, const Vec &goal, int depth) -> F {
		const Meet m = meet(p, d);
		if (!m.what) return std::fabs(d[0] - goal[0]) + std::fabs(d[2] - goal[2]) < 1e-12;
		if (m.what != 2 || depth > 12) return 0;
		const F r = sheetBack(std::fabs(in(d, m.n)));
		const Vec at = add(p, d, m.t);
		F k = (1 - r) * reaches(add(at, m.n, -OFF), d, goal, depth + 1);
		if (r > .003) { d[windows[m.id].axis] *= -1; k += r * reaches(add(at, m.n, OFF), d, goal, depth + 1); }
		return k;
	};
	const int N = mode == "glass" ? 256 : 96;
	if (mode != "lamps") for (int s = 0; s < (int)suns.size(); s++) {
		const Vec d = mul(suns[s].to, -1);
		if (mode == "glass") {
			for (const Glass &g : glasses) for (int after = 0; after < 4; after++) for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) {
				// Any point of the disc, for the soft edge of a spot.
				const F h = suns[s].sin * std::sqrt(std::fmod((i * N + j) * .7548776662466927, 1.)), f = 2 * pi * std::fmod((i * N + j) * .5698402909980532, 1.);
				const Vec sun = turnTo(suns[s].to, {h * std::cos(f), h * std::sin(f), std::sqrt(1 - h * h)});
				const Vec to{sun[0] * (after & 1 ? -1 : 1), sun[1], sun[2] * (after & 2 ? -1 : 1)}, way = mul(to, -1);
				const Vec o = add(add(g.c, turnTo(way, {2 * g.r * ((i + .5) / N - .5), 2 * g.r * ((j + .5) / N - .5), 0})), way, -2 * g.r);
				F t0, t1; Vec a, b;
				if (!through(g, o, way, t0, t1, a, b) || in(a, way) >= 0) continue;
				const Vec at = add(add(o, way, t0), a, OFF);
				if (const F k = reaches(at, to, sun, 0); k > .002) { Ray x{at, way, k}; x.way.after = after; land(x, s); }
			}
		} else for (const Window &w : windows) for (int i = 0; i < N; i++) for (int j = 0; j < N; j++) {
			Vec p; p[w.axis] = w.at; p[w.axis == 0] = w.a0 + (w.a1 - w.a0) * (i + .5) / N; p[w.axis == 2 ? 1 : 2] = w.b0 + (w.b1 - w.b0) * (j + .5) / N;
			if (!meet(add(p, d, -1e-6), suns[s].to).what) land({add(p, d, 1e-6), d}, s);
		}
	}
	std::map<int, F> most;
	if (mode == "glass") { // the strongest places of each sun are enough
		std::map<int, std::vector<F>> all;
		auto sum = [](const Place &q) { F s = 0; for (const Hit &h : q.hits) s += h.k; return s; };
		for (const auto &[k, box] : places) all[k[5]].push_back(sum(box));
		for (auto &[k, v] : all) std::sort(v.rbegin(), v.rend());
		for (auto i = places.begin(); i != places.end();) { const auto &v = all[i->first[5]]; if (v.size() > 48 && sum(i->second) <= v[48]) i = places.erase(i); else ++i; }
	}
	for (const auto &[k, box] : places) {
		const auto &[lo, hi, hits] = box;
		const int u = k[0] == 0, v = k[0] == 2 ? 1 : 2;
		Bright b{k[0], k[1], lo[k[0]], lo[u] - .01, lo[v] - .01, hi[u] + .01, hi[v] + .01, 0, std::vector<F>(FINE * FINE, 0)};
		for (const Hit &h : hits) b.power += h.k, b.odds[b.part(h.p[u], h.p[v])] += h.k;
		b.sun = k[5];
		for (const Hit &h : hits) if (h.body >= 0) {
			auto w = std::find_if(b.ways.begin(), b.ways.end(), [&](const Ways &x) { return x.body == h.body; });
			if (w == b.ways.end()) w = b.ways.insert(w, {h.body, {}});
			auto x = std::find_if(w->ways.begin(), w->ways.end(), [&](const auto &y) { return y.first == h.way; });
			if (x == w->ways.end()) w->ways.push_back({h.way, h.k}); else x->second += h.k;
		}
		for (Ways &w : b.ways) { F all = 0; for (auto &x : w.ways) all += x.second; for (auto &x : w.ways) x.second = .8 * x.second / all + .2 / w.ways.size(); }
		for (F &o : b.odds) o = .75 * o / b.power + .25 / (FINE * FINE);
		most[k[5]] = std::max(most[k[5]], b.power);
		brights.push_back(b);
	}
	{ int i = 0; for (const auto &[k, box] : places) { F &w = brights[i++].power; w = std::max(1e-3, w / most[k[5]]); } }
	if (mode == "day") for (const Window &w : windows) brights.push_back({w.axis, 0, w.at, w.a0, w.b0, w.a1, w.b1});
	if (mode == "lamps") for (const Lamp &l : lamps) for (int k = 0; k < 6; k++) {
		Vec d{}; d[k / 2] = k % 2 ? 1 : -1;
		const Meet m = meet(l.at, d);
		if (m.what != 1 || m.t > 1.5) continue;
		const Rect &f = faces[m.id];
		const int u = f.axis == 0, v = f.axis == 2 ? 1 : 2;
		for (const F r : {m.t, 3 * m.t}) brights.push_back({f.axis, f.sign, f.at, l.at[u] - r, l.at[v] - r, l.at[u] + r, l.at[v] + r});
	}
}
// How much of each aim and bright place is seen from a cell of the room, by a few rays each. A floor of 2% is kept.
struct Seen {
	static constexpr F SIZE = .5;
	Vec lo{}; int n[3]{}; std::vector<float> v; int each = 0;
	void fill(Vec from, Vec to, int threads) {
		each = aims.size() + brights.size();
		if (!each) return;
		lo = from;
		for (int x = 0; x < 3; x++) n[x] = std::ceil((to[x] - from[x]) / SIZE);
		v.assign(size_t(n[0]) * n[1] * n[2] * each, .02f);
		std::atomic<int> next{0};
		std::vector<std::thread> team;
		for (int t = 0; t < threads; t++) team.emplace_back([&] { for (int c; (c = next++) < n[0] * n[1] * n[2];) {
			std::mt19937_64 e(977 + c);
			auto draw = [&] { return (e() >> 11) * 0x1.0p-53; };
			const int R = 24;
			for (int k = 0; k < each; k++) {
				int seen = 0;
				for (int i = 0; i < R; i++) {
					const Vec p{lo[0] + SIZE * (c % n[0] + draw()), lo[1] + SIZE * (c / n[0] % n[1] + draw()), lo[2] + SIZE * (c / n[0] / n[1] + draw())};
					Vec q;
					if (k < (int)aims.size()) for (int x = 0; x < 3; x++) q[x] = aims[k].c[x] + aims[k].r * .5 * (2 * draw() - 1);
					else { const Bright &b = brights[k - aims.size()]; q[b.axis] = b.at; q[b.axis == 0] = b.a0 + (b.a1 - b.a0) * draw(); q[b.axis == 2 ? 1 : 2] = b.b0 + (b.b1 - b.b0) * draw(); }
					const Vec d = add(q, p, -1); const F far = len(d);
					if (!(far > 1e-6)) { seen++; continue; }
					Vec o = p; F left = far - 1e-4 - (k < (int)aims.size() ? aims[k].r : 0);
					if (left <= 0) { seen++; continue; }
					Meet m = meet(o, mul(d, 1 / far));
					for (int j = 0; j < 8 && (m.what == 2 || m.what == 4) && m.t < left; j++) { const F step = m.t + (m.what == 4 ? .1 : 1e-6); o = add(o, d, step / far); left -= step; m = meet(o, mul(d, 1 / far)); }
					seen += m.t >= left;
				}
				v[size_t(c) * each + k] = std::max(.02f, float(seen) / R);
			}
		} });
		for (auto &t : team) t.join();
	}
	const float *at(const Vec &p) const {
		int k[3];
		for (int x = 0; x < 3; x++) k[x] = std::clamp(int((p[x] - lo[x]) / SIZE), 0, std::max(0, n[x] - 1));
		return &v[(size_t(k[2]) * n[1] * n[0] + size_t(k[1]) * n[0] + k[0]) * each];
	}
} seenFrom;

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
	// A lamp seen straight, or in a series of panes: from p to the image, unfolding it pane by pane.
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
		if (m.what != 2 || depth > 4000) return; // every step goes on along one straight unfolded line
		const Window &w = windows[m.id];
		const F r = sheetBack(std::fabs(d[w.axis]) / far);
		const Vec at = add(p, d, m.t / far);
		if (count && w.axis == windows[planes[count - 1]].axis && w.at == windows[planes[count - 1]].at)
			toLamp(add(at, m.n, OFF), l, planes, count - 1, whole, mul(keep, r), true, shutHere, depth + 1, f);
		if (l.shadow) { this->w.panes++; toLamp(add(at, m.n, -OFF), l, planes, count, whole, mul(keep, 1 - r), true, true, depth + 1, f); this->w.panes--; }
	}
	// Planes that turn the light, one after the other, never one twice in a row: a series without an end,
	// cut by chance. `k` is one over the chance of what is drawn.
	static F more() { return planes().size() > 1 ? .3 : 0; }
	static F chance(const std::vector<int> &v) { return (1 - more()) / planes().size() * (v.size() > 1 ? std::pow(more() / (planes().size() - 1), v.size() - 1) : 1); }
	std::vector<int> turns(F &k) {
		const auto &all = planes();
		const F on = more();
		int last = draw(e) * all.size();
		std::vector<int> v{all[last]};
		while (on > 0 && draw(e) < on) {
			last = (last + 1 + int(draw(e) * (all.size() - 1))) % all.size();
			v.push_back(all[last]);
		}
		k = 1 / chance(v);
		return v;
	}
	void lamps3(const Vec &p, const Vec &n, const std::function<void(int, const Vec &, const Vec &, bool, bool)> &f) {
		for (int s = 0; s < (int)lamps.size(); s++) for (int turn = 0; turn < 2; turn++) {
			// Straight, and one of the images in place of all.
			if (turn && planes().empty()) continue;
			F k = 1;
			const std::vector<int> way = turn ? turns(k) : std::vector<int>{};
			Vec goal = lamps[s].at;
			for (int k : way) goal[windows[k].axis] = 2 * windows[k].at - goal[windows[k].axis];
			const Vec d = add(goal, p, -1);
			const F far = len(d);
			if (in(d, n) <= 0) continue;
			toLamp(p, lamps[s], way.data(), way.size(), far, {k, k, k}, false, false, 0, [&](const Vec &v, bool t, bool closed) { f(s, mul(d, 1 / far), v, t, closed); });
		}
	}
	// ---- the discs seen through glass ----
	// One way is drawn: the panes that turn it before the glass, the turns within the glass, the turn that panes give
	// it after. All of these together are every way through one body. What passes through two bodies is left out.
	struct Patch { Vec d, x, y; F a, b, share; }; // a flat oval of directions about d
	static F odds(const Patch &q, const Vec &d) {
		const F c = in(d, q.d);
		if (c <= 0) return 0;
		const F x = in(d, q.x) / q.a, y = in(d, q.y) / q.b;
		return x * x + y * y < 1 ? c / (pi * q.a * q.b) : 0;
	}
	// Where a ball shows the disc about `to` to `p`: the way stays in the plane of the ball's middle, so one angle tells all.
	static void inBall(const Vec &p, const Glass &g, F n, int order, const Vec &to, F sine, std::vector<Patch> &out) {
		const Vec q = add(g.c, p, -1);
		const F far = std::max(len(q), g.r * (1 + 1e-9));
		const Vec u = norm(q);
		Vec v = add(to, u, -in(to, u));
		if (len(v) < 1e-9) v = turnTo(u, {1, 0, 0});
		const F aim = std::atan2(len(v), in(to, u));
		v = norm(v);
		const Vec side{u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
		auto angle = [&](F i) { return std::asin(std::clamp(g.r / far * std::sin(i), -1., 1.)); };
		auto miss = [&](F i) {
			const F sign = i < 0 ? -1 : 1, r = std::asin(std::sin(i) / n);
			const F h = angle(i) + (order < 0 ? sign * pi - 2 * i : -(2 * (i - r) + order * (sign * pi - 2 * r)));
			return std::remainder(h - aim, 2 * pi);
		};
		auto put = [&](F i, F a, F b) {
			const F t = angle(i), top = std::min(.9, g.r / far);
			out.push_back({add(mul(u, std::cos(t)), v, std::sin(t)), add(mul(u, -std::sin(t)), v, std::cos(t)), side, std::clamp(a, 1e-7, top), std::clamp(b, 1e-7, top), 0});
		};
		auto wide = [&](F i) { return std::min(std::fabs(std::sin(angle(i))) + 1e-6, sine * std::fabs(std::sin(angle(i))) / std::max(1e-9, std::sin(aim))); };
		const int N = 64;
		F last[3]{}, at[3]{};
		for (int k = 0; k <= N; k++) {
			const F i = (pi / 2 - 1e-6) * (2. * k / N - 1) + 1e-9, m = miss(i);
			last[0] = last[1]; last[1] = last[2]; last[2] = m; at[0] = at[1]; at[1] = at[2]; at[2] = i;
			if (k && last[1] * last[2] <= 0 && std::fabs(last[1] - last[2]) < pi) {
				F a = at[1], b = at[2];
				for (int j = 0; j < 40; j++) { const F c = (a + b) / 2; (miss(c) * last[1] > 0 ? a : b) = c; }
				const F e = 1e-5, slope = std::remainder(miss(a + e) - miss(a - e), 2 * pi) / (angle(a + e) - angle(a - e));
				put(a, sine / std::max(1e-9, std::fabs(slope)), wide(a));
			}
			// A fold of the light: the disc may show there though its middle does not.
			if (k > 1 && (last[1] - last[0]) * (last[2] - last[1]) < 0 && std::fabs(last[1] - last[0]) < 1 && std::fabs(last[2] - last[1]) < 1) {
				F a = at[0], b = at[2]; const F sign = last[1] > last[0] ? 1 : -1;
				for (int j = 0; j < 40; j++) { const F c = a + (b - a) / 3, d = b - (b - a) / 3; (sign * miss(c) < sign * miss(d) ? a : b) = sign * miss(c) < sign * miss(d) ? c : d; }
				const F m0 = miss(a), e = 1e-3;
				if (std::fabs(m0) > 4 * sine) continue;
				const F da = (angle(a + e) - angle(a - e)) / 2, bend = std::fabs(miss(a + e) + miss(a - e) - 2 * m0) / (da * da);
				put(a, std::sqrt(2 * (std::fabs(m0) + 2 * sine) / std::max(bend, 1e-6)), wide(a));
			}
		}
		F all = 0;
		for (Patch &q : out) all += q.share = q.a * q.b;
		for (Patch &q : out) q.share = .7 * q.share / all + .3 / out.size();
	}
	static constexpr F GROW[3] = {1.15, 4, 16}, OFTEN[3] = {.8, .15, .05};
	Vec within(const std::vector<Patch> &patches) {
		F u = draw(e);
		size_t i = 0;
		while (i + 1 < patches.size() && u >= patches[i].share) u -= patches[i++].share;
		const Patch &o = patches[i];
		const F v = draw(e), big = GROW[v < OFTEN[0] ? 0 : v < OFTEN[0] + OFTEN[1] ? 1 : 2];
		const F r = std::sqrt(draw(e)), a = 2 * pi * draw(e), x = r * std::cos(a) * std::min(.7, big * o.a), y = r * std::sin(a) * std::min(.7, big * o.b);
		return add(add(mul(o.x, x), o.y, y), o.d, std::sqrt(1 - x * x - y * y));
	}
	static F chances(const std::vector<Patch> &patches, const Vec &d) {
		F sum = 0;
		for (const Patch &o : patches) for (int i = 0; i < 3; i++) { Patch big = o; big.a = std::min(.7, GROW[i] * o.a); big.b = std::min(.7, GROW[i] * o.b); sum += o.share * OFTEN[i] * odds(big, d); }
		return sum;
	}
	// Where a ball shows a small place at `goal` to `p`, off its front or through it. Only where to look, as in `shown`.
	static void throughBall(const Vec &p, const Glass &g, const Vec &goal, F size, std::vector<Patch> &out) {
		const Vec q = add(g.c, p, -1), t = add(goal, g.c, -1);
		const F far = len(q);
		if (far <= g.r * 1.0001) return;
		const Vec u = mul(q, 1 / far);
		Vec v = add(t, u, -in(t, u));
		const F off = len(v), tu = in(t, u);
		v = off < 1e-9 ? turnTo(u, {1, 0, 0}) : mul(v, 1 / off);
		const Vec side{u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]};
		const int N = 48;
		for (int order = -1; order < 1; order++) {
			// By incidence: how far the way passes from the goal, in the plane of p, the middle and the goal. False if it leads away.
			auto miss = [&](F i, F &m) {
				const F h = std::asin(g.r / far * std::sin(i)), b = std::asin(std::sin(i) / g.n);
				F at = pi - (i - h), go; // polar angle of the point on the ball, and of the way there
				at = i >= 0 ? at : -pi - (i - h);
				if (order < 0) go = h + (i >= 0 ? pi : -pi) - 2 * i; else { go = h - 2 * (i - b); at -= (i >= 0 ? pi : -pi) - 2 * b; }
				const F x = tu - g.r * std::cos(at), y = off - g.r * std::sin(at);
				m = std::cos(go) * y - std::sin(go) * x;
				return std::cos(go) * x + std::sin(go) * y > 0;
			};
			auto angle = [&](F i) { return std::asin(g.r / far * std::sin(i)); };
			F last = 0, was = 0; bool good = false;
			for (int k = 0; k <= N; k++) {
				const F i = (pi / 2 - 1e-6) * (2. * k / N - 1) + 1e-9;
				F m; const bool ok = miss(i, m);
				if (k && ok && good && m * last <= 0) {
					F a = was, b = i, x;
					for (int j = 0; j < 30; j++) { const F c = (a + b) / 2; miss(c, x); (x * last > 0 ? a : b) = c; }
					F lo, hi; const F e = 1e-5; miss(a - e, lo); miss(a + e, hi);
					const F h = angle(a), slope = std::fabs((hi - lo) / (angle(a + e) - angle(a - e))), top = std::min(.9, g.r / far), s = std::fabs(std::sin(h));
					out.push_back({add(mul(u, std::cos(h)), v, std::sin(h)), add(mul(u, -std::sin(h)), v, std::cos(h)), side,
						std::clamp(size / std::max(1e-9, slope), 1e-6, top), std::clamp(std::min(s + 1e-3, size * s / std::max(1e-9, off)), 1e-6, top), 0});
				}
				last = m; was = i; good = ok;
			}
		}
	}
	bool approach(Vec o, Vec d, const std::vector<int> &turn, int body, F &k, Vec &hit, Vec &n) {
		int left = turn.size();
		for (int i = 0; i < 4000; i++) {
			const Meet m = meet(o, d);
			if (m.what == 4 && m.id == body && !left) { hit = add(o, d, m.t); n = m.n; return true; }
			if (m.what != 2) return false;
			const Window &q = windows[m.id];
			const F r = sheetBack(std::fabs(d[q.axis]));
			o = add(o, d, m.t);
			if (left && windows[turn[left - 1]].axis == q.axis && windows[turn[left - 1]].at == q.at) { left--; k *= r; d[q.axis] = -d[q.axis]; o = add(o, m.n, OFF); }
			else { k *= 1 - r; w.pass(paneColour); o = add(o, m.n, -OFF); }
		}
		return false;
	}
	static F bends(const Glass &g, const Weight &w) { if (!(g.cauchy > 0)) return g.n; const F um = Colours::nm(w.step[0]) / 1000; return g.n + g.cauchy / um / um; }
	void leg(const Glass &g, F t) { w.pass({std::exp(-g.k[0] * t), std::exp(-g.k[1] * t), std::exp(-g.k[2] * t)}); }
	// Every time that a way within a block leaves it along `out`.
	void inBlock(const Glass &g, Vec o, Vec d, F n, const Vec &out, F k, const std::function<void(const Vec &, F)> &f) {
		for (int i = 0; i < 400 && k > 1e-12; i++) {
			F t0, t1; Vec a, b;
			if (!through(g, o, d, t0, t1, a, b)) return;
			leg(g, t1);
			o = add(o, d, t1);
			if (glued && g.rests && b[1] < -.5) return;
			const F c = in(d, b), r = fresnel(c, 1 / n), q2 = 1 - n * n * (1 - c * c);
			if (q2 > 0) { const Vec x = add(mul(d, n), b, std::sqrt(q2) - n * c); if (len(add(x, out, -1)) < 1e-8) f(add(o, b, OFF), k * (1 - r)); }
			k *= r; d = add(d, b, -2 * c); o = add(o, b, -1e-12);
		}
	}
	void discs(const Vec &p, const Vec &n, const std::function<void(int, const Vec &, const Vec &)> &f) {
		const Weight was = w;
		static thread_local std::vector<Patch> patches;
		for (int s = 0; s < (int)suns.size(); s++) for (int body = 0; body < (int)glasses.size(); body++) {
			if (inside >= 0 && body != inside) continue;
			const Glass &g = glasses[body];
			const Sun &q = suns[s];
			w = was;
			// Most of the time a way that lights this place, as far as `landings` could tell; else any way at all.
			const Ways *told = nullptr;
			if (inside < 0) for (const Bright &b : brights) if (b.sun == s && n[b.axis] * b.sign > .5 && std::fabs(p[b.axis] - b.at) < 1e-4 && p[b.axis == 0] >= b.a0 && p[b.axis == 0] <= b.a1 && p[b.axis == 2 ? 1 : 2] >= b.b0 && p[b.axis == 2 ? 1 : 2] <= b.b1)
				for (const Ways &x : b.ways) if (x.body == body) told = &x;
			const F mix = told ? .6 : 0;
			const bool panes = !planes().empty();
			Way way;
			F none;
			if (draw(e) < mix) { F u = draw(e); size_t i = 0; while (i + 1 < told->ways.size() && u >= told->ways[i].second) u -= told->ways[i++].second; way = told->ways[i].first; }
			else {
				if (inside < 0 && panes && draw(e) < .15) way.turn = turns(none);
				if (const F u = draw(e); u >= .7) way.after = 1 + std::min(2, int((u - .7) * 10));
				if (inside >= 0);
				else if (!g.sphere) { if (draw(e) >= .4) way.within = 1 + std::min(6, int(7 * draw(e))); }
				else if (const F u = draw(e); u >= .6) { if (u < .75) way.within = -1; else for (way.within = 1; way.within < 14 && draw(e) < .4;) way.within++; }
			}
			F any = way.after ? .1 : .7;
			if (inside < 0) {
				if (panes) any *= way.turn.empty() ? .85 : .15 * chance(way.turn);
				const int o = way.within;
				any *= !g.sphere ? (o ? .6 / 7 : .4) : o == 0 ? .6 : o < 0 ? .15 : o > 14 ? 0 : .25 * std::pow(.4, o - 1) * (o < 14 ? .6 : 1);
			}
			const F whole = 1 / ((1 - mix) * any + (told ? mix * told->of(way) : 0)); // one over the chance of the way
			const std::vector<int> &turn = way.turn;
			Vec eye = p, sign{1, 1, 1};
			for (int i = (int)turn.size() - 1; i >= 0; i--) { const Window &x = windows[turn[i]]; eye[x.axis] = 2 * x.at - eye[x.axis]; sign[x.axis] *= -1; }
			if (inside < 0 && in(by(add(g.c, eye, -1), sign), n) < -g.r) continue;
			const Vec after{way.after & 1 ? -1. : 1., 1, way.after & 2 ? -1. : 1.};
			if (g.cauchy > 0) w.disperse(e);
			const F bend = bends(g, w);
			auto ends = [&](const Vec &from, const Vec &out, const Vec &d, const Vec &power) {
				toSun(from, out, by(out, after), power, false, [&](const Vec &k, bool) { f(s, d, k); });
			};
			if (g.sphere) {
				const int order = way.within;
				patches.clear();
				inBall(eye, g, bend, order, by(q.to, after), q.sin, patches);
				const Vec mid = add(g.c, eye, -1);
				const F ratio = std::min(1., g.r / len(mid)), cap = ratio * ratio / (1 + std::sqrt(1 - ratio * ratio)), base = patches.empty() ? 1 : .1;
				Vec d;
				F u = draw(e);
				if (u < base) {
					const F z = 1 - cap * draw(e), a = 2 * pi * draw(e), x = std::sqrt(std::max(0., 1 - z * z));
					d = turnTo(norm(mid), {x * std::cos(a), x * std::sin(a), z});
				} else {
					d = within(patches);
				}
				F density = in(d, norm(mid)) >= 1 - cap ? base / (2 * pi * cap) : 0;
				density += (1 - base) * chances(patches, d);
				const Vec go = by(d, sign);
				if (in(go, n) <= 0) continue;
				Vec hit, up;
				F k = whole / density;
				if (!approach(p, go, turn, body, k, hit, up)) continue;
				const F c = -in(d, up), r = fresnel(c, bend);
				Vec out, from;
				if (order < 0) { k *= r; out = add(d, up, 2 * c); from = add(hit, up, OFF); }
				else {
					k *= 1 - r;
					Vec x = norm(add(mul(d, 1 / bend), up, c / bend - std::sqrt(1 - (1 - c * c) / bend / bend)));
					from = hit;
					for (int i = 0; ; i++) {
						F t0, t1; Vec a, b;
						if (!through(g, from, x, t0, t1, a, b)) { k = 0; break; }
						leg(g, t1);
						from = add(from, x, t1);
						const F z = in(x, b), back = fresnel(z, 1 / bend);
						if (i < order) { k *= back; x = add(x, b, -2 * z); from = add(from, b, -1e-12); continue; }
						k *= 1 - back;
						out = norm(add(mul(x, bend), b, std::sqrt(std::max(0., 1 - bend * bend * (1 - z * z))) - bend * z));
						from = add(from, b, OFF);
						break;
					}
				}
				if (!(k > 0)) continue;
				const F z = in(by(out, after), q.to);
				if (z > 0 && 1 - z * z < q.sin * q.sin) ends(from, out, go, mul(q.L, k));
				continue;
			}
			const F r = q.sin * std::sqrt(draw(e)), a = 2 * pi * draw(e);
			const Vec to = turnTo(q.to, {r * std::cos(a), r * std::sin(a), std::sqrt(1 - r * r)}), out = by(to, after);
			const Vec power = mul(q.L, pi * q.sin * q.sin / in(q.to, to));
			const Vec axes[3] = {g.ax, {0, 1, 0}, g.az};
			if (inside >= 0) {
				// It leaves by the lid or by one of the two sides that face the light, after turns in the sides.
				const int face = std::min(2, int(3 * draw(e))), flip = 4 * draw(e);
				const Vec up = mul(axes[face], in(out, axes[face]) > 0 ? 1 : -1);
				const F c = in(out, up), ci = std::sqrt(1 - (1 - c * c) / bend / bend);
				Vec d = add(mul(out, 1 / bend), up, ci - c / bend);
				if (flip & 1) d = add(d, g.ax, -2 * in(d, g.ax));
				if (flip & 2) d = add(d, g.az, -2 * in(d, g.az));
				if (in(d, n) <= 0) continue;
				inBlock(g, p, d, bend, out, 12 * whole * c / (bend * bend * ci), [&](const Vec &from, F k) { ends(from, out, d, mul(power, k)); });
				continue;
			}
			// A block leaves every way as it came, but for turns in its faces.
			const int flip = way.within;
			Vec d = out;
			for (int x = 0; x < 3; x++) if (flip >> x & 1) d = add(d, axes[x], -2 * in(d, axes[x]));
			const Vec go = by(d, sign);
			if (in(go, n) <= 0) continue;
			Vec hit, up;
			F k = whole;
			if (!approach(p, go, turn, body, k, hit, up)) continue;
			const F c = -in(d, up), back = fresnel(c, bend);
			if (len(add(add(d, up, 2 * c), out, -1)) < 1e-8) ends(add(hit, up, OFF), out, go, mul(power, k * back));
			inBlock(g, hit, norm(add(mul(d, 1 / bend), up, c / bend - std::sqrt(1 - (1 - c * c) / bend / bend))), bend, out, k * (1 - back), [&](const Vec &from, F v) { ends(from, out, go, mul(power, v)); });
		}
		w = was;
	}
	struct Spot { Vec d; F w, share; }; // a direction, how far about it to look, and how often
	// Where polished metal shows a sun or a lamp to `p`. Only where to look: a spot that is missed or hidden costs time, not truth.
	static void shown(const Vec &p, const Vec &n, bool far, const Vec &light, std::vector<Spot> &spots) {
		const F wide = far ? .02 : .04, tight = .0065; // the disc of the sun and the spread of the normals
		auto toward = [&](const Vec &x) { return far ? light : norm(add(light, x, -1)); };
		auto near = [&](F way, const Vec &x) { return far ? 0 : way / len(add(light, x, -1)); };
		// `at` is the place on the metal, `up` its normal. Most looks go where it is seen and the light reaches it.
		auto take = [&](const Vec &to, F w, const Vec &at, const Vec &up) {
			if (in(to, n) <= -.02) return;
			const Vec way = add(at, p, -1);
			const Meet m = meet(p, norm(way)), x = meet(add(at, up, 1e-6), toward(at));
			const bool seen = in(norm(way), n) > 0 && m.t > len(way) - 1e-5 && (far ? x.what % 2 == 0 : x.what % 2 == 0 || x.t > len(add(light, at, -1)));
			const F share = seen ? 1 : .02;
			for (; ; w = std::max(3 * w, wide * 1e-3)) { spots.push_back({to, std::min(w, wide), share}); if (w >= wide) break; }
		};
		for (const Rect &f : faces) {
			const Skin &k = skinOf[f.skin];
			if (k.metal < .5 || k.a > POLISHED || (p[f.axis] - f.at) * f.sign <= 0) continue;
			Vec d = far ? light : add(light, p, -1);
			if (far ? d[f.axis] * f.sign <= 0 : (light[f.axis] - f.at) * f.sign <= 0) continue;
			d[f.axis] = far ? -d[f.axis] : 2 * f.at - light[f.axis] - p[f.axis];
			d = norm(d);
			const F t = (f.at - p[f.axis]) / d[f.axis], off = .02 * t + 1e-3;
			const int u = f.axis == 0, v = f.axis == 2 ? 1 : 2;
			if (t > 0 && p[u] + d[u] * t > f.a0 - off && p[u] + d[u] * t < f.a1 + off && p[v] + d[v] * t > f.b0 - off && p[v] + d[v] * t < f.b1 + off) {
				Vec at, up{};
				at[f.axis] = f.at; up[f.axis] = f.sign;
				at[u] = std::clamp(p[u] + d[u] * t, f.a0 + 1e-4, f.a1 - 1e-4); at[v] = std::clamp(p[v] + d[v] * t, f.b0 + 1e-4, f.b1 - 1e-4);
				take(d, tight / (1 + near(t, at)), at, up);
			}
		}
		auto settle = [](Vec &m, const auto &next) { for (int i = 0; i < 60; i++) { const Vec was = m; m = next(m); if (len(add(m, was, -1)) < 1e-7) break; } };
		for (int i = 0; i < (int)rounds.size(); i++) {
			const Round &b = rounds[i]; // the aims begin with these
			if (skinOf[b.skin].a > POLISHED || in(add(b.c, p, -1), n) < -std::hypot(b.r, b.half)) continue;
			const Vec q = add(p, b.c, -1);
			if (b.sphere) {
				auto sun = [&](const Vec &m) { return toward(add(b.c, m, b.r)); };
				Vec m = norm(add(norm(q), sun(norm(q))));
				settle(m, [&](const Vec &m) { return norm(add(m, norm(add(norm(add(q, m, -b.r)), sun(m))))); });
				const Vec to = add(mul(m, b.r), q, -1), at = add(b.c, m, b.r);
				const F away = len(to), c = in(sun(m), m);
				if (c > 0) take(norm(to), tight / (1 + 2 * away / (b.r * std::max(c, .05)) + near(away, at)), at, m);
				continue;
			}
			// The lid, then the side, where light keeps its fall.
			const F lid = b.c[1] + b.half;
			Vec d = far ? light : add(light, p, -1);
			d[1] = far ? -d[1] : 2 * lid - light[1] - p[1];
			d = norm(d);
			const F t = (b.half - q[1]) / d[1];
			if (p[1] > lid && t > 0 && (far || light[1] > lid) && std::hypot(q[0] + d[0] * t, q[2] + d[2] * t) < b.r + .02 * t + 1e-3) take(d, tight / (1 + near(t, add(p, d, t))), add(p, d, t), {0, 1, 0});
			const Vec q2{q[0], 0, q[2]}, l2 = far ? Vec{light[0], 0, light[2]} : Vec{light[0] - b.c[0], 0, light[2] - b.c[2]};
			if (len(q2) <= b.r || (!far && len(l2) <= b.r)) continue;
			auto sun = [&](const Vec &m) { return norm(far ? l2 : add(l2, m, -b.r)); };
			Vec m = norm(add(norm(q2), sun(norm(q2))));
			settle(m, [&](const Vec &m) { return norm(add(m, norm(add(norm(add(q2, m, -b.r)), sun(m))))); });
			Vec to = add(mul(m, b.r), q2, -1);
			const F away = len(to), c = in(sun(m), m);
			to[1] = far ? light[1] / len(l2) * away : (light[1] - p[1]) * away / (away + len(add(l2, m, -b.r)));
			if (c > 0 && std::fabs(q[1] + to[1]) < b.half + .05) take(norm(to), tight / (1 + 2 * away / (b.r * std::max(c, .05)) + near(away, add(p, to))), add(p, to), m);
		}
	}
	// A way out of a matte place, with its share of looks at the glass and metal.
	// With `given`, only the density of that way.
	Vec look(const Vec &p, const Vec &n, F share, F &density, const Vec *given = nullptr) {
		if (inside >= 0) {
			const F r = draw(e), a = 2 * pi * draw(e);
			const Vec d = given ? *given : turnTo(n, {std::sqrt(r) * std::cos(a), std::sqrt(r) * std::sin(a), std::sqrt(1 - r)});
			density = std::max(0., in(d, n)) / pi;
			return d;
		}
		const float *seen = seenFrom.at(p);
		F omega[MOST], pull[MOST], total = 0;
		const int k = aims.size();
		for (int i = 0; i < k; i++) {
			const Vec q = add(aims[i].c, p, -1);
			const F dd = in(q, q), rr = aims[i].r * aims[i].r;
			omega[i] = dd <= rr * 1.0001 || in(q, n) < -aims[i].r ? 0 : 1 - std::sqrt(1 - rr / dd);
			total += pull[i] = std::sqrt(omega[i]) * seen[i];
		}
		if (total == 0) share = 0;
		// Bright places, by how much of the view they fill.
		static thread_local std::vector<F> weight;
		const int most = brights.size();
		weight.assign(most, 0);
		F sum = 0;
		for (int i = 0; i < most; i++) {
			const Bright &b = brights[i];
			const int u = b.axis == 0, v = b.axis == 2 ? 1 : 2;
			const F off = p[b.axis] - b.at;
			if (std::fabs(off) < 1e-3 || off * b.sign < 0) continue;
			bool front = false;
			for (int c = 0; c < 4; c++) { Vec q; q[b.axis] = b.at; q[u] = c & 1 ? b.a1 : b.a0; q[v] = c & 2 ? b.b1 : b.b0; front |= in(add(q, p, -1), n) > 0; }
			if (!front) continue;
			const F area = (b.a1 - b.a0) * (b.b1 - b.b0), x = std::max({0., b.a0 - p[u], p[u] - b.a1}), y = std::max({0., b.b0 - p[v], p[v] - b.b1});
			sum += weight[i] = std::sqrt(b.power * area / (area + pi * (off * off + x * x + y * y))) * seen[k + i];
		}
		const F bright = sum > 0 ? (mode == "lamps" ? .15 : .3) : 0;
		// Polished metal shows a sun in one small spot. The spots are worked out, and looked at often; and a
		// polished face square to the axes may show it after a pane has turned it, so all turns get some looks.
		const F narrow = .02, glance = mode == "day" ? .03 : 0;
		auto turned = [&](int k) { Vec c = suns[k / 8].to; for (int x = 0; x < 3; x++) if (k >> x & 1) c[x] = -c[x]; return c; };
		const int turns = 8 * suns.size();
		static thread_local std::vector<Spot> spots;
		spots.clear();
		if (mode == "day") for (const Sun &q : suns) shown(p, n, true, q.to, spots);
		if (mode == "lamps") for (const Lamp &q : lamps) shown(p, n, false, q.at, spots);
		// A ball of glass shows the places that light through glass makes bright: some of them, drawn anew, are sought through it.
		static thread_local std::vector<Patch> lens;
		lens.clear();
		if (mode == "glass") for (const Glass &g : glasses) if (g.sphere) {
			const Vec to = add(g.c, p, -1);
			const F far = len(to);
			if (far > 6 || in(to, n) < -g.r) continue;
			static thread_local std::vector<F> near;
			near.assign(most, 0);
			F sum = 0;
			for (int i = 0; i < most; i++) {
				const Bright &b = brights[i];
				const Vec c = add([&] { Vec c; c[b.axis] = b.at; c[b.axis == 0] = (b.a0 + b.a1) / 2; c[b.axis == 2 ? 1 : 2] = (b.b0 + b.b1) / 2; return c; }(), g.c, -1);
				if (c[b.axis] * b.sign > g.r || !b.sign) continue;
				sum += near[i] = b.power / (in(c, c) + g.r * g.r);
			}
			if (sum > 0) for (int k = 0; k < 4; k++) {
				F u = draw(e) * sum;
				int i = 0;
				while (i + 1 < most && u >= near[i]) u -= near[i++];
				while (near[i] == 0) i--;
				const Bright &b = brights[i];
				int c = 0;
				u = draw(e);
				while (c + 1 < FINE * FINE && u >= b.odds[c]) u -= b.odds[c++];
				Vec q; q[b.axis] = b.at; q[b.axis == 0] = b.a0 + (b.a1 - b.a0) * (c % FINE + .5) / FINE; q[b.axis == 2 ? 1 : 2] = b.b0 + (b.b1 - b.b0) * (c / FINE + .5) / FINE;
				throughBall(p, g, q, std::max(b.a1 - b.a0, b.b1 - b.b0) / FINE * .8, lens);
			}
		}
		for (Patch &q : lens) q.share = 1. / lens.size();
		const F sought = lens.empty() ? 0 : .25;
		F all = 0;
		for (const Spot &q : spots) all += q.share;
		const F often = std::min(.45, .45 * all), rest = 1 - glance - often - bright - sought;
		const F all2 = sum;
		auto whole = [&](const Vec &d) {
			F sum = rest * mixed(p, n, d, omega, pull, k, total, share);
			if (glance > 0) sum += glance * glances(d, turned, turns, narrow);
			if (sought > 0) sum += sought * chances(lens, d);
			for (const Spot &q : spots) { const F c = in(d, q.d); if (c > 0 && len(add(d, q.d, -c)) < q.w) sum += often * q.share / all * c / (pi * q.w * q.w); }
			if (bright > 0) for (int i = 0; i < most; i++) if (weight[i] > 0) {
				const Bright &b = brights[i];
				const int u = b.axis == 0, v = b.axis == 2 ? 1 : 2;
				const F t = (b.at - p[b.axis]) / d[b.axis], x = p[u] + d[u] * t, y = p[v] + d[v] * t;
				if (t > 0 && x >= b.a0 && x <= b.a1 && y >= b.b0 && y <= b.b1) sum += bright * weight[i] / all2 * (b.odds.empty() ? 1 : b.odds[b.part(x, y)] * FINE * FINE) * t * t / ((b.a1 - b.a0) * (b.b1 - b.b0) * std::fabs(d[b.axis]));
			}
			return sum;
		};
		if (given) { density = whole(*given); return *given; }
		if (const F way = draw(e); way < glance + often) {
			Spot q{{}, narrow, 0};
			if (way < glance) q.d = turned(draw(e) * turns);
			else { F u = draw(e) * all; size_t i = 0; while (i + 1 < spots.size() && u >= spots[i].share) u -= spots[i++].share; q = spots[i]; }
			const F r = q.w * std::sqrt(draw(e)), a = 2 * pi * draw(e);
			const Vec d = turnTo(q.d, {r * std::cos(a), r * std::sin(a), std::sqrt(1 - r * r)});
			density = whole(d);
			return d;
		}
		else if (way < glance + often + bright) {
			F u = draw(e) * all2;
			int i = 0;
			while (i + 1 < most && u >= weight[i]) u -= weight[i++];
			while (weight[i] == 0) i--;
			const Bright &b = brights[i];
			Vec q;
			F x = draw(e), y = draw(e);
			if (!b.odds.empty()) {
				F u = draw(e);
				int c = 0;
				while (c + 1 < FINE * FINE && u >= b.odds[c]) u -= b.odds[c++];
				x = (c % FINE + x) / FINE; y = (c / FINE + y) / FINE;
			}
			q[b.axis] = b.at; q[b.axis == 0] = b.a0 + (b.a1 - b.a0) * x; q[b.axis == 2 ? 1 : 2] = b.b0 + (b.b1 - b.b0) * y;
			const Vec d = norm(add(q, p, -1));
			density = whole(d);
			return d;
		}
		else if (way < glance + often + bright + sought) {
			const Vec d = within(lens);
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
			while (i + 1 < k && u >= pull[i]) u -= pull[i++];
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
	static F mixed(const Vec &p, const Vec &n, const Vec &d, const F *omega, const F *pull, int k, F total, F share) {
		F density = (1 - share) * std::max(0., in(d, n)) / pi;
		if (share > 0) for (int i = 0; i < k; i++) if (omega[i] > 0) {
			const Vec q = add(aims[i].c, p, -1);
			if (in(d, q) / len(q) >= 1 - omega[i]) density += share * pull[i] / total / (2 * pi * omega[i]);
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
		F pick = 0;
		if (s && lobe == 2) pick = 1;
		else if (s && lobe == 0 && s->eta > 0) { const F a = lum(schlick(s->f0, ol[2])), b = lum(s->base); pick = b == 0 ? 1 : std::clamp(a / (a + b), .15, .85); }
		const bool polish = s && s->a < POLISHED;
		if (inside < 0 && mode != "glass") {
			auto join = [&](int source, const Vec &d, const Vec &light, bool t, bool closed, bool lamp) {
				Vec m, g;
				parts(d, m, g);
				if (polish && !lamp) { // the lobe finds the disc too: each counts by its odds
					const Sun &q = suns[source - sun0];
					const F mine = 16 / (pi * q.sin * q.sin), other = pick * lobeOdds(*s, ol, local(d));
					g = mul(g, mine / (mine + other));
				}
				if (first) { // the sensor itself, not a place on the way
					if (!(lamp && closed && !lamps[source - lamp0].shadow)) put(source, t ? 1 : 0, light, add(m, g));
					return;
				}
				const bool open = lamp && !lamps[source - lamp0].shadow;
				if (!(open && closed)) put(source, 4, light, m);
				if (!(open && (closed || shut))) put(source, returned ? 4 : 3, light, g);
			};
			if (mode == "day") suns4(p, n, polish ? 16 : 1, [&](int i, const Vec &d, const Vec &l, bool t) { join(sun0 + i, d, l, t, false, false); });
			else lamps3(p, n, [&](int i, const Vec &d, const Vec &l, bool t, bool c) { join(lamp0 + i, d, l, t, c, true); });
		}
		if (first && inside >= 0) { // a sensor in glass meets n^2 of the radiance outside
			const Glass &g = glasses[inside];
			if (g.cauchy > 0) w.disperse(e);
			const F um = Colours::nm(w.step[0]) / 1000, r = g.cauchy > 0 ? g.n + g.cauchy / um / um : g.n;
			w.grow(r * r);
			if (g.cauchy > 0 && !waves) w.held *= r * r, w.c = {1, 1, 1};
		}
		if (mode == "glass") discs(p, n, [&](int source, const Vec &d, const Vec &light) {
			Vec m, g;
			parts(d, m, g);
			if (polish) g = {}; // left to the lobe
			if (first) return put(source, 2, light, add(m, g));
			put(source, 6, light, m);
			put(source, returned ? 6 : 5, light, g);
		});
		// Go on by one lobe.
		if (s && lobe == 2 && s->eta == 0) return false; // no gloss to look at
		Vec keep;
		if (mirror = draw(e) < pick; mirror) {
			// Normals that `o` sees (Heitz 2018): a point on the lit half of a disc, thrown up to the stretched dome.
			const Vec v = norm({s->a * ol[0], s->a * ol[1], ol[2]});
			const F flat = v[0] * v[0] + v[1] * v[1];
			const Vec t1 = flat > 0 ? mul(Vec{-v[1], v[0], 0}, 1 / std::sqrt(flat)) : Vec{1, 0, 0}, t2{v[1] * t1[2] - v[2] * t1[1], v[2] * t1[0] - v[0] * t1[2], v[0] * t1[1] - v[1] * t1[0]};
			const F r = std::sqrt(draw(e)), a = 2 * pi * draw(e), x = r * std::cos(a), k = .5 * (1 + v[2]), y = (1 - k) * std::sqrt(1 - x * x) + k * r * std::sin(a);
			const Vec q = add(add(mul(t1, x), t2, y), v, std::sqrt(std::max(0., 1 - x * x - y * y)));
			const Vec hl = norm({s->a * q[0], s->a * q[1], std::max(0., q[2])});
			const F oh = in(ol, hl);
			const Vec il = add(mul(hl, 2 * oh), ol, -1);
			if (polish || inside >= 0) {
				if (oh <= 0 || il[2] <= 0) return false;
				// f cos / density
				const F f = fresnel(oh, s->eta);
				keep = mul(s->metal == 0 ? Vec{f, f, f} : schlick(s->f0, oh), visible(ol[2], il[2], s->a) * il[2] * 2 * (ol[2] + tail(ol[2], s->a)) / pick);
				found = polish ? pick * lobeOdds(*s, ol, il) : 0;
				way = turnTo(n, il);
			} else { // a broad gloss also looks where a matte place would: what is drawn counts by the odds of both
				const F eyes = first ? .5 : .25;
				F density;
				if (draw(e) < eyes) way = look(p, n, share, density);
				else {
					if (oh <= 0 || il[2] <= 0) return false;
					way = turnTo(n, il);
					look(p, n, share, density, &way);
				}
				if (!(in(way, n) > 0)) return false;
				const Vec to = local(way);
				density = eyes * density + (1 - eyes) * lobeOdds(*s, ol, to);
				if (!(density > 0)) return false;
				keep = mul(gloss(*s, ol, to), to[2] / density / pick);
				found = 0;
			}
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
		mirror = mirror && polish;
		chain = false;
		if (inside >= 0) chain = shut = true, solid = solid || first; // it goes on through the block
		w.pass(keep);
		at = p;
		return true;
	}
	Vec at{}, way{};
	bool mirror = false; // the last thing opaque was polished and its lobe was drawn
	F found = 0; // with these odds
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
		if (mirror && mode != "lamps" && chain == (mode == "glass")) for (int i = 0; i < (int)suns.size(); i++) {
			const Sun &q = suns[i];
			const F c = in(d, q.to), other = 16 / (pi * q.sin * q.sin);
			if (c > 0 && 1 - c * c < q.sin * q.sin) put(sun0 + i, kind(sheet, returned, broad, any && chain), q.L, chain ? Vec{1, 1, 1} : mul({1, 1, 1}, found / (found + other)));
		}
	}
	void meets(const Meet &m, const Skin &s) {
		if (m.what == 3) met = rounds[m.id].sphere ? 7 : 8;
		else if (s.metal > .5) met = 6;
		else for (int x = 0; x < 3; x++) if (std::fabs(m.n[x]) > .5) met = 2 * x + (m.n[x] > 0);
	}
	bool stays() {
		const F size = w.size();
		if (!(size > 0)) return false;
		if (size < .3) { const F stay = std::max(size / .3, .03); if (draw(e) >= stay) return false; w.grow(1 / stay); }
		return true;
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
			if (s.dead || c <= 0) return;
			meets(m, s);
			// What the odds have made heavy goes on as many light ones, or one long way would carry a mean.
			if (const F heavy = w.size(); heavy > 1.5) {
				const int parts = std::min(int(std::ceil(heavy)), 256);
				w.grow(1. / parts);
				for (int i = 1; i < parts; i++) {
					Path other = *this;
					if (other.vertex(p, m.n, &s, mul(way, -1), 0, false, .15) && other.stays()) other.run();
				}
			}
			if (!vertex(p, m.n, &s, mul(way, -1), 0, false, .15)) return;
			if (!stays()) return;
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
	F share = .35;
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
	else for (const Glass &g : glasses) aims.push_back({g.c, g.r});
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
	landings(mode);
	if (getenv("AIMS")) std::cerr << aims.size() << " aims, " << brights.size() << " bright places\n";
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
	seenFrom.fill({0, 0, 0}, room == "hall" ? Vec{24, 8.5, 16} : Vec{14, 3.2, 9}, threads);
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
					// A path is split and stopped by its weight, so it starts here as heavy as from a sensor that takes all light.
					const F full = pi / std::max(.02, lum(q.lobe == 2 ? s->f0 : s->base));
					path.w.grow(full); path.scale /= full;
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
