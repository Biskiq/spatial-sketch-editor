// Forward reference: photons from the lights, in FP64. Its rooms are solid boxes written by hand from
// the plan, its events are drawn one at a time, and it shares no code with `reverse.cpp` or with
// production. Only the numbers of inputs/<room>.txt are common to all three.
//
//   clang++ -O3 -std=c++20 -mcpu=native forward.cpp -o forward
//   ./forward <room> <source|all> <photons per batch> <batches> <seed> <out prefix>
//             [sensors=<file>] [cells=<file>] [defect=<name>] [contact=glued] [colour=waves] [threads=N]
//             [d1=<letters>] [gloss=<file>] [patches=<file>] [flights=all]
//
// Classes of light, by what happened between the light and the place where it lands:
//   0 direct  1 sheet: panes only  2 solid: glass bodies, no opaque lobe  3 broad: an opaque
//   specular lobe  4 returned: at least one diffuse bounce  5, 6 as 3 and 4, but a glass body came
//   before the first opaque surface.
//
// No photon is ever worth more than the mean of its wavelengths at the start / .9. Of the two lobes of an opaque surface each goes
// on with a chance of at least what it keeps of every wavelength, and where the two chances add up to more than one, both may go on.
// Two events do add to a weight: the one draw of a wavelength at dispersive glass, by at most 1 / .9 (`given` is kept to that too), and
// roulette, which lifts each wavelength to at most a tenth of `given`. So what lands on a sensor after the first landing is on average at
// most a share `back` of it, and `back` of that, and so on. `<out>.<light>.bounds` holds these numbers, the sums
// over first landings, and by itself what lands from a branch that forked off; `judge.py` makes of them
// a bound on the light in all the histories that were met too seldom, or never.
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
using std::string, std::vector;
constexpr double PI = 3.14159265358979323846;
struct V {
	double x, y, z;
	double operator[](int i) const { return i == 0 ? x : i == 1 ? y : z; }
	double &operator[](int i) { return i == 0 ? x : i == 1 ? y : z; }
};
V operator+(V a, V b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
V operator-(V a, V b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
V operator*(V a, double s) { return {a.x * s, a.y * s, a.z * s}; }
V operator*(V a, V b) { return {a.x * b.x, a.y * b.y, a.z * b.z}; }
double dot(V a, V b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
V cross(V a, V b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
V unit(V a) { return a * (1 / std::sqrt(dot(a, a))); }
double luma(V a) { return .2126 * a.x + .7152 * a.y + .0722 * a.z; }
void frame(V n, V &a, V &b) {
	a = unit(std::fabs(n.x) < .7 ? cross(n, {1, 0, 0}) : cross(n, {0, 1, 0}));
	b = cross(n, a);
}

// xoshiro256+, seeded by splitmix64.
struct Random {
	uint64_t s[4];
	explicit Random(uint64_t seed) {
		for (auto &v : s) {
			uint64_t z = (seed += 0x9e3779b97f4a7c15ull);
			z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ull;
			z = (z ^ (z >> 27)) * 0x94d049bb133111ebull;
			v = z ^ (z >> 31);
		}
	}
	double operator()() {
		const uint64_t r = s[0] + s[3], t = s[1] << 17;
		s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3]; s[2] ^= t;
		s[3] = (s[3] << 45) | (s[3] >> 19);
		return (r >> 11) * 0x1.0p-53;
	}
};

// ---- spectrum: the conventions of the project's dispersive light, worked out again ----
double bump(double l, double m, double a, double b) {
	const double t = (l - m) / (l < m ? a : b);
	return std::exp(-.5 * t * t);
}
double ramp(double a, double b, double x) {
	const double t = std::clamp((x - a) / (b - a), 0., 1.);
	return t * t * (3 - 2 * t);
}
V partsAt(double l) {
	const double red = ramp(570, 600, l), blue = 1 - ramp(480, 510, l);
	return {red, 1 - red - blue, blue};
}
V observerAt(double l) {
	const double X = 1.056 * bump(l, 599.8, 37.9, 31) + .362 * bump(l, 442, 16, 26.7) - .065 * bump(l, 501.1, 20.4, 26.2),
		Y = .821 * bump(l, 568.8, 46.9, 40.5) + .286 * bump(l, 530.9, 16.3, 31.1),
		Z = 1.217 * bump(l, 437, 11.8, 36) + .681 * bump(l, 459, 26, 13.8);
	return {3.2404542 * X - 1.5371385 * Y - .4985314 * Z, -.969266 * X + 1.8760108 * Y + .041556 * Z,
		.0556434 * X - .2040259 * Y + 1.0572252 * Z};
}
struct Spectrum {
	V dual[3];
	Spectrum() {
		V g[3] = {};
		for (double l = 380.125; l < 780; l += .25)
			for (int j = 0; j < 3; j++) g[j] = g[j] + observerAt(l) * (partsAt(l)[j] * .25);
		// The columns of the inverse are the cross products of the rows over the determinant.
		const double det = dot(g[0], cross(g[1], g[2]));
		const V a = cross(g[1], g[2]) * (1 / det), b = cross(g[2], g[0]) * (1 / det), c = cross(g[0], g[1]) * (1 / det);
		for (int i = 0; i < 3; i++) dual[i] = {a[i], b[i], c[i]};
	}
	V colour(double l) const {
		const V t = observerAt(l);
		return dual[0] * t.x + dual[1] * t.y + dual[2] * t.z;
	}
} const SPECTRUM;
// Wavelengths come from the middles of 8,000 equal steps, whose colours are kept.
constexpr int STEPS = 8000, LANES = 16;
struct Steps {
	vector<V> parts, colour;
	vector<double> luma;
	Steps() { for (int i = 0; i < STEPS; i++) { parts.push_back(partsAt(at(i))); colour.push_back(SPECTRUM.colour(at(i)) * 400); luma.push_back(::luma(colour[i])); } }
	static double at(int i) { return 380 + (i + .5) * 400 / STEPS; }
} const STEP;
// Colours multiply channel by channel until light meets dispersive glass, or, with `colour=waves`,
// wavelength by wavelength from the lamp on, as production has it for this light.
bool waves = false;

// ---- frozen numbers ----
struct Matter {
	V rho{}, f0{};
	double rough = 1, metal = 0, alpha = 1, eta = 0;
	bool black = false, receives = true;
	double spread = 0; // mean of the gloss
	V later{}; // what of it `d1=g` hands on
	V under{}; // albedo of the matte part below the gloss
	vector<double> albedo; // of the gloss, by the square root of the cosine: it changes fastest near grazing
	double node(int i) const { const double x = double(i) / (albedo.size() - 1); return x * x; }
	double at(double c) const {
		const int n = albedo.size() - 1, i = std::min<int>(std::sqrt(c) * n, n - 1);
		const double lo = node(i), hi = node(i + 1);
		return albedo[i] + (c - lo) / (hi - lo) * (albedo[i + 1] - albedo[i]);
	}
};
struct Light {
	string id;
	int kind; // 0 distant, 1 point, 2 sky
	V to{}, at{}, power{};
	double radius = 0, range = 0;
	bool shadow = true;
	int columns = 0, rows = 0;
	vector<V> sky;
	vector<double> pick;
	double total = 0;
};
std::map<string, Matter> matters;
vector<Light> lights;
V sheetColour;

double interfaceR(double c, double eta) { // unpolarised, eta = n beyond / n here
	const double s2 = (1 - c * c) / (eta * eta);
	if (s2 >= 1) return 1;
	const double t = std::sqrt(1 - s2), s = (c - eta * t) / (c + eta * t), p = (eta * c - t) / (eta * c + t);
	return (s * s + p * p) / 2;
}
double smithL(double c, double a) { return (std::sqrt(1 + a * a * (1 - c * c) / (c * c)) - 1) / 2; }
// A normal seen from `o`, by reflecting a cap of the sphere (Dupuy and Benyoub 2023).
V visibleNormal(V o, double a, double u, double v) {
	const V w = unit({a * o.x, a * o.y, o.z});
	const double phi = 2 * PI * u, z = (1 - v) * (1 + w.z) - w.z, r = std::sqrt(std::max(0., 1 - z * z));
	const V h{r * std::cos(phi) + w.x, r * std::sin(phi) + w.y, z + w.z};
	return unit({a * h.x, a * h.y, std::max(1e-300, h.z)});
}
void prepare(Matter &m) {
	const double r = std::max(.045, m.rough), top = std::max({m.f0.x, m.f0.y, m.f0.z});
	m.alpha = r * r;
	if (top <= 0) { m.under = m.rho; return; }
	m.eta = (1 + std::sqrt(top)) / (1 - std::sqrt(top));
	if (m.metal >= 1) return;
	const int N = 128;
	m.albedo.resize(N + 1);
	// How much the gloss of a clear coat of index `eta` throws back, by midpoint sums.
	for (int i = 0; i <= N; i++) {
		const double c = std::max(1e-6, m.node(i));
		const V o{std::sqrt(1 - c * c), 0, c};
		const int K = 400;
		double sum = 0;
		for (int j = 0; j < K; j++) for (int k = 0; k < K; k++) {
			const V h = visibleNormal(o, m.alpha, (j + .5) / K, (k + .5) / K);
			const double d = dot(o, h), z = 2 * d * h.z - o.z;
			if (z > 0) sum += interfaceR(d, m.eta) * (1 + smithL(c, m.alpha)) / (1 + smithL(c, m.alpha) + smithL(z, m.alpha));
		}
		m.albedo[i] = sum / K / K;
	}
	double mean = 0;
	for (int i = 0; i < 4000; i++) { const double c = (i + .5) / 4000; mean += 2 * c * m.at(c) / 4000; }
	m.spread = mean;
	for (int i = 0; i < 3; i++) m.under[i] = m.metal > 0 ? m.rho[i] / (1 - mean) : std::min(1., m.rho[i] / (1 - mean));
	for (double &e : m.albedo) e = (1 - e) / std::sqrt(1 - mean); // the way in or out, half of the mean each
}
void readInputs(const string &room) {
	std::ifstream in("inputs/" + room + ".txt");
	if (!in) { std::cerr << "no inputs for " << room << "\n"; exit(1); }
	string line, word;
	while (std::getline(in, line)) {
		std::istringstream s(line);
		s >> word;
		if (word == "material") {
			Matter m;
			s >> word >> m.rho.x >> m.rho.y >> m.rho.z >> m.f0.x >> m.f0.y >> m.f0.z >> m.rough >> m.metal;
			matters[word] = m;
		} else if (word == "sheet") s >> sheetColour.x >> sheetColour.y >> sheetColour.z;
		else if (word == "distant") {
			Light l; l.kind = 0;
			s >> l.id >> l.to.x >> l.to.y >> l.to.z >> l.radius >> l.power.x >> l.power.y >> l.power.z;
			l.to = unit(l.to); lights.push_back(l);
		} else if (word == "point") {
			Light l; l.kind = 1; int shadow;
			s >> l.id >> l.at.x >> l.at.y >> l.at.z >> l.power.x >> l.power.y >> l.power.z >> l.range >> shadow;
			l.shadow = shadow; lights.push_back(l);
		} else if (word == "sky") {
			Light l; l.kind = 2;
			s >> l.id >> l.columns >> l.rows;
			for (int j = 0; j < l.rows; j++) {
				std::getline(in, line);
				std::istringstream row(line);
				const double solid = (std::cos(PI * j / l.rows) - std::cos(PI * (j + 1) / l.rows)) * 2 * PI / l.columns;
				for (int i = 0; i < l.columns; i++) {
					V c{};
					if (line != "0") row >> c.x >> c.y >> c.z;
					l.sky.push_back(c);
					l.pick.push_back(l.total += luma(c) * solid);
				}
			}
			lights.push_back(l);
		}
	}
}

// ---- rooms ----
struct Box { V lo, hi; int face[6]; }; // matter of -x +x -y +y -z +z
struct Pane { int axis; double at; double lo[2], hi[2]; }; // spans the two other axes, in order
struct Body { // a round or turned thing
	int kind; // 0 mirror sphere, 1 closed upright cylinder, 2 glass sphere, 3 glass block
	V c; double r; V half{}; V ax{1, 0, 0}, az{0, 0, 1};
	int matter = 0; bool glued = false; double n = 1, cauchy = 0; V sigma{};
};
vector<Matter> palette;
vector<Box> boxes;
vector<Pane> panes;
vector<Body> bodies;
V houseLo, houseHi;
std::map<string, V> glosses;
int matter(const string &id) {
	static std::map<string, int> known;
	if (auto k = known.find(id); k != known.end()) return k->second;
	Matter m;
	if (id == "black") { m.black = true; m.receives = false; }
	else if (!matters.count(id)) { std::cerr << "no material " << id << "\n"; exit(1); }
	else prepare(m = matters[id]);
	if (!glosses.empty()) m.later = glosses[id];
	else if (m.metal < 1 && m.rough >= std::sqrt(.1)) m.later = {m.spread, m.spread, m.spread};
	palette.push_back(m);
	return known[id] = palette.size() - 1;
}
void box(V lo, V hi, int all, int top = -1) {
	Box b{lo, hi, {all, all, all, all, all, all}};
	if (top >= 0) b.face[3] = top;
	boxes.push_back(b);
}
void block(V c, V size, int m) { box(c - size * .5, c + size * .5, m); }
struct Hole { double a, b, y0, y1; bool glazed = false; };
// A wall along x (`axis` 0) or z (2) from a to b, centred on `mid`, with holes cut out of it.
void wall(int axis, double mid, double a, double b, double y0, double y1, vector<Hole> holes, int m) {
	auto piece = [&](double from, double to, double low, double high) {
		if (to - from < 1e-12 || high - low < 1e-12) return;
		if (axis == 0) box({from, low, mid - .1}, {to, high, mid + .1}, m);
		else box({mid - .1, low, from}, {mid + .1, high, to}, m);
	};
	double at = a;
	for (const Hole &h : holes) {
		piece(at, h.a, y0, y1);
		piece(h.a, h.b, y0, h.y0);
		piece(h.a, h.b, h.y1, y1);
		if (h.glazed) panes.push_back(axis == 0 ? Pane{2, mid, {h.a, h.y0}, {h.b, h.y1}} : Pane{0, mid, {h.y0, h.a}, {h.y1, h.b}});
		at = h.b;
	}
	piece(at, b, y0, y1);
}
V sigmaOf(V t, double d) { return {-std::log(t.x) / d, -std::log(t.y) / d, -std::log(t.z) / d}; }
// A block that stands on something: over a film of air too thin to see, or `contact=glued`, with nothing
// between the glass and what is below, which is how production and the C2 oracle take it.
constexpr double GAP = 1e-6;
bool glued = false;
void glassBlock(V c, double turn, V half, bool rests = true) {
	Body b{3, c + V{0, GAP, 0}, std::sqrt(dot(half, half))};
	b.half = half; b.ax = {std::cos(turn), 0, -std::sin(turn)}; b.az = {std::sin(turn), 0, std::cos(turn)};
	b.glued = glued && rests;
	b.n = 1.49; b.cauchy = .008; b.sigma = sigmaOf({.96, .72, .36}, .8);
	bodies.push_back(b);
}
void orb(V c) {
	Body b{2, c, .34};
	b.n = 1.52; b.sigma = sigmaOf({.93, .98, .96}, .6);
	bodies.push_back(b);
}
void sheetFacing(double x0, double z0, double x1, double z1, double y, bool up, int m) {
	const int black = matter("black");
	Box b{{x0, up ? y - 1e-6 : y, z0}, {x1, up ? y : y + 1e-6, z1}, {black, black, black, black, black, black}};
	b.face[up ? 3 : 2] = m;
	boxes.push_back(b);
}
void gallery() {
	const int plaster = matter("4416d9e1"), concrete = matter("02a62183"), lid = matter("0f3ba75c"),
		walnut = matter("3b5b953f"), marble = matter("5eff2aa3"), travertine = matter("99a240fc");
	box({0, -.3, 0}, {4.6, 0, 9}, concrete, marble);
	box({4.6, -.3, 0}, {9.4, 0, 9}, concrete, walnut);
	box({9.4, -.3, 0}, {14, 0, 9}, concrete, travertine);
	sheetFacing(.1, .1, 4.5, 8.9, 3.2, false, lid);
	sheetFacing(4.7, .1, 9.3, 8.9, 3.2, false, lid);
	sheetFacing(9.5, .1, 13.9, 8.9, 3.2, false, lid);
	wall(0, 0, -.1, 14.1, 0, 3.2, {{1.35, 3.25, .95, 2.45, true}, {5.9, 8.1, .95, 2.45, true}, {10.75, 12.65, .95, 2.45, true}}, plaster);
	wall(0, 9, -.1, 14.1, 0, 3.2, {{6.1, 7.9, 1.05, 2.45, true}}, plaster);
	wall(2, 0, .1, 8.9, 0, 3.2, {}, plaster);
	wall(2, 14, .1, 8.9, 0, 3.2, {{3.2, 5.8, .85, 2.65, true}}, plaster);
	wall(2, 4.6, .1, 8.9, 0, 3.2, {{3.85, 5.15, 0, 2.25}}, plaster);
	wall(2, 9.4, .1, 8.9, 0, 3.2, {{3.85, 5.15, 0, 2.25}}, plaster);
	block({2.1, .42, 2.9}, {.95, .84, .95}, matter("a4668c1e"));
	block({6.2, .42, 4.7}, {.95, .84, .95}, matter("ffee7169"));
	block({7.9, .3, 2.1}, {.8, .6, .8}, matter("82f6c6a3"));
	block({11.4, .3, 4.4}, {.9, .6, .9}, matter("950ac9c2"));
	block({2.3, .22, 7.4}, {1.9, .44, .55}, matter("95e29bd9"));
	block({7.2, .22, 7.4}, {1.9, .44, .55}, matter("95e29bd9"));
	block({13.84, 1.65, 2.7}, {.05, 1.5, 1}, matter("dc9334c9"));
	// The framed picture that lies on the floor.
	const int picture = matter("2f714ace"), timber = matter("0b81018f"), mat = matter("41e3edd2");
	box({6.822, .04, 2.822}, {6.84, .065, 3.878}, timber);
	box({8.16, .04, 2.822}, {8.178, .065, 3.878}, timber);
	box({6.84, .04, 2.822}, {8.16, .065, 2.84}, timber);
	box({6.84, .04, 3.86}, {8.16, .065, 3.878}, timber);
	sheetFacing(6.9, 2.9, 8.1, 3.8, .04, true, picture);
	sheetFacing(6.84, 2.84, 6.9, 3.86, .042, true, mat);
	sheetFacing(8.1, 2.84, 8.16, 3.86, .042, true, mat);
	sheetFacing(6.9, 2.84, 8.1, 2.9, .042, true, mat);
	sheetFacing(6.9, 3.8, 8.1, 3.86, .042, true, mat);
	sheetFacing(6.84, 2.84, 8.16, 3.86, .036, true, mat);
	bodies.push_back({0, {2.1, 1.23, 2.9}, .38}); bodies.back().matter = matter("fbdbdfae");
	bodies.push_back({1, {7.9, .96, 2.1}, .28, {0, .36, 0}}); bodies.back().matter = matter("1ee26669");
	orb({6.2, 1.2, 4.7});
	glassBlock({11.4, 1, 4.4}, .18, {.25, .4, .21});
	houseLo = {-.1, -.3, -.1}; houseHi = {14.1, 3.21, 9.1};
}
// The east bay of the C2 oracle: a pane, a block on its plinth, a floor, and nothing else.
void east() {
	const int plaster = matter("eastbay0");
	box({0, -.3, 0}, {14, 0, 9}, matter("black"), plaster);
	block({11.4, .3, 4.4}, {.9, .6, .9}, plaster);
	panes.push_back({0, 14, {.85, 3.2}, {2.65, 5.8}});
	glassBlock({11.4, 1, 4.4}, .18, {.25, .4, .21});
	houseLo = {-.1, -.3, -.1}; houseHi = {14.1, 3.2, 9.1};
}
void hall() {
	const int plaster = matter("dfe9a3cb"), concrete = matter("98565f5e"), marble = matter("a40d313d"),
		travertine = matter("e9ab064f"), column = matter("80bab0b1"), plinth = matter("5ae506b6");
	box({0, -.3, 0}, {24, 0, 16}, concrete, marble);
	// The upper floor around its two openings.
	box({0, 4.2, 0}, {24, 4.5, 5.5}, concrete, travertine);
	box({0, 4.2, 11.5}, {24, 4.5, 16}, concrete, travertine);
	box({0, 4.2, 5.5}, {6.5, 4.5, 11.5}, concrete, travertine);
	box({11.5, 4.2, 5.5}, {13.5, 4.5, 11.5}, concrete, travertine);
	box({18.5, 4.2, 5.5}, {24, 4.5, 11.5}, concrete, travertine);
	box({0, 8.5, 0}, {24, 8.8, 16}, concrete);
	const vector<Hole> north{{1.8, 4.2, .6, 3.2, true}, {7.8, 10.2, .6, 3.2, true}, {13.8, 16.2, .6, 3.2, true}, {19.8, 22.2, .6, 3.2, true}},
		south{{4.2, 7.8, 5.5, 7.9, true}, {10.2, 13.8, 5.5, 7.9, true}, {16.2, 19.8, 5.5, 7.9, true}};
	for (int up = 0; up < 2; up++) {
		const double a = up ? 4.5 : 0, b = up ? 8.5 : 4.2;
		wall(0, 0, -.1, 24.1, a, b, up ? vector<Hole>{} : north, plaster);
		wall(0, 16, -.1, 24.1, a, b, up ? south : vector<Hole>{}, plaster);
		wall(2, 0, .1, 15.9, a, b, {}, plaster);
		wall(2, 24, .1, 15.9, a, b, up ? vector<Hole>{{5, 7, 5.5, 7.5, true}} : vector<Hole>{}, plaster);
	}
	wall(0, 2.5, .1, 23.9, 0, 4.2, {{1.6, 2.8, 0, 2.4}, {13.2, 14.8, 0, 2.8}}, plaster);
	wall(2, 5, 2.6, 15.9, 0, 4.2, {{11.8, 13.2, 0, 2.6}}, plaster);
	wall(2, 20, 11.9, 15.9, 0, 4.2, {{14.35, 15.25, 0, 2.2}}, plaster);
	wall(0, 12, 20.1, 23.9, 0, 4.2, {}, plaster);
	for (double x : {7., 12., 17.}) block({x, 2.1, 12}, {.5, 4.2, .5}, column);
	for (double x : {9.5, 14.5, 19.5}) block({x, 2.1, 5}, {.5, 4.2, .5}, column);
	block({9, .42, 8.5}, {.95, .84, .95}, plinth);
	block({20.5, 4.92, 6}, {.95, .84, .95}, plinth);
	block({16, .42, 8}, {.95, .84, .95}, plinth);
	block({9, .42, 1.3}, {.95, .84, .95}, plinth);
	bodies.push_back({0, {20.5, 5.73, 6}, .38}); bodies.back().matter = matter("c731f92e");
	bodies.push_back({1, {16, 1.21, 8}, .28, {0, .36, 0}}); bodies.back().matter = matter("08f532a0");
	orb({9, 1.2, 8.5});
	glassBlock({9, 1.25, 1.3}, 0, {.25, .4, .21}, false);
	houseLo = {-.1, -.3, -.1}; houseHi = {24.1, 8.8, 16.1};
}

// ---- rays ----
enum { NOTHING, WALL, PANE, BODY };
struct Hit { int kind = NOTHING, index = 0, face = 0; double t = 1e300; V n{}; };
// The boxes again, by coordinate, so that the compiler can test two at a time.
struct Slabs { vector<double> lo[3], hi[3], near; } slabs;
void packBoxes() {
	for (const Box &b : boxes) for (int k = 0; k < 3; k++) { slabs.lo[k].push_back(b.lo[k]); slabs.hi[k].push_back(b.hi[k]); }
}
// Where the ray enters and leaves a body, if it does.
bool span(const Body &b, V o, V d, double &t0, double &t1, V &n0, V &n1) {
	const V p = o - b.c;
	if (b.kind == 0 || b.kind == 2) {
		// Half of the chord from the foot of the perpendicular.
		const double m = -dot(p, d);
		const V foot = p + d * m;
		const double q = b.r * b.r - dot(foot, foot);
		if (q <= 0) return false;
		const double h = std::sqrt(q);
		t0 = m - h; t1 = m + h;
		n0 = (foot - d * h) * (1 / b.r); n1 = (foot + d * h) * (1 / b.r);
		return true;
	}
	t0 = -1e300; t1 = 1e300;
	auto slab = [&](double at, double way, double half, V axis) {
		if (std::fabs(way) < 1e-300) return std::fabs(at) < half;
		double a = (-half - at) / way, c = (half - at) / way;
		V na = axis * -1, nc = axis;
		if (a > c) { std::swap(a, c); std::swap(na, nc); }
		if (a > t0) { t0 = a; n0 = na; }
		if (c < t1) { t1 = c; n1 = nc; }
		return t0 < t1;
	};
	if (b.kind == 3)
		return slab(dot(p, b.ax), dot(d, b.ax), b.half.x, b.ax) && slab(p.y, d.y, b.half.y, {0, 1, 0}) && slab(dot(p, b.az), dot(d, b.az), b.half.z, b.az);
	if (!slab(p.y, d.y, b.half.y, {0, 1, 0})) return false;
	const double a = d.x * d.x + d.z * d.z, m = p.x * d.x + p.z * d.z, c = p.x * p.x + p.z * p.z - b.r * b.r;
	if (a < 1e-300) return c < 0;
	const double q = m * m - a * c;
	if (q <= 0) return false;
	const double a0 = (-m - std::sqrt(q)) / a, a1 = (-m + std::sqrt(q)) / a;
	if (a0 > t0) { t0 = a0; n0 = {(p.x + d.x * a0) / b.r, 0, (p.z + d.z * a0) / b.r}; }
	if (a1 < t1) { t1 = a1; n1 = {(p.x + d.x * a1) / b.r, 0, (p.z + d.z * a1) / b.r}; }
	return t0 < t1;
}
Hit trace(V o, V d, vector<double> &near) {
	Hit hit;
	const int n = boxes.size();
	const V i{1 / d.x, 1 / d.y, 1 / d.z};
	const double *lx = slabs.lo[0].data(), *ly = slabs.lo[1].data(), *lz = slabs.lo[2].data(), *hx = slabs.hi[0].data(), *hy = slabs.hi[1].data(), *hz = slabs.hi[2].data();
	double *out = near.data();
	for (int k = 0; k < n; k++) {
		const double ax = (lx[k] - o.x) * i.x, bx = (hx[k] - o.x) * i.x, ay = (ly[k] - o.y) * i.y, by = (hy[k] - o.y) * i.y, az = (lz[k] - o.z) * i.z, bz = (hz[k] - o.z) * i.z;
		const double nx = ax < bx ? ax : bx, fx = ax < bx ? bx : ax, ny = ay < by ? ay : by, fy = ay < by ? by : ay, nz = az < bz ? az : bz, fz = az < bz ? bz : az;
		double a = nx > ny ? nx : ny; a = a > nz ? a : nz;
		double b = fx < fy ? fx : fy; b = b < fz ? b : fz;
		out[k] = (a > 0 && a < b) ? a : 1e300;
	}
	for (int k = 0; k < n; k++) if (out[k] < hit.t) { hit.t = out[k]; hit.index = k; hit.kind = WALL; }
	if (hit.kind == WALL) {
		const Box &b = boxes[hit.index];
		double best = -1e300;
		for (int k = 0; k < 3; k++) if (d[k] != 0) {
			const double t = ((d[k] > 0 ? b.lo[k] : b.hi[k]) - o[k]) * i[k];
			if (t > best) { best = t; hit.face = 2 * k + (d[k] > 0 ? 0 : 1); }
		}
		hit.n = {}; hit.n[hit.face / 2] = hit.face % 2 ? 1 : -1;
	}
	for (int k = 0; k < (int)panes.size(); k++) {
		const Pane &p = panes[k];
		const double t = (p.at - o[p.axis]) * i[p.axis];
		if (!(t > 0 && t < hit.t)) continue;
		const V q = o + d * t;
		const double u = p.axis == 0 ? q.y : q.x, v = p.axis == 0 ? q.z : q.y;
		if (u < p.lo[0] || u > p.hi[0] || v < p.lo[1] || v > p.hi[1]) continue;
		hit.t = t; hit.kind = PANE; hit.index = k; hit.n = {}; hit.n[p.axis] = d[p.axis] > 0 ? -1 : 1;
	}
	for (int k = 0; k < (int)bodies.size(); k++) {
		double a, b; V na, nb;
		if (span(bodies[k], o, d, a, b, na, nb) && a > 0 && a < hit.t) { hit.t = a; hit.kind = BODY; hit.index = k; hit.n = na; }
	}
	return hit;
}

// ---- where light is counted ----
struct Sensor { string name; int axis, sign; double at, lo[2], hi[2]; int eye = 0; V to{}; };
vector<Sensor> sensors;
struct Cell { int axis, sign; double at, lo[2], hi[2]; };
vector<Cell> cells;
constexpr double BIN = .125;
struct Plane { int axis, sign; double at; int nu = 0, nv = 0; double u0 = 0, v0 = 0; vector<vector<int>> bins; vector<int> sensors; };
vector<Plane> planes;
int planeOf(int axis, int sign, double at) {
	for (int i = 0; i < (int)planes.size(); i++) if (planes[i].axis == axis && planes[i].sign == sign && std::fabs(planes[i].at - at) < 2e-5) return i;
	return -1;
}
vector<std::array<int, 6>> facePlane;
void placeCells() {
	std::map<int, vector<int>> own;
	auto want = [&](int axis, int sign, double at) {
		int p = planeOf(axis, sign, at);
		if (p < 0) { planes.push_back({axis, sign, at}); p = planes.size() - 1; }
		return p;
	};
	for (int i = 0; i < (int)cells.size(); i++) own[want(cells[i].axis, cells[i].sign, cells[i].at)].push_back(i);
	for (auto &[p, list] : own) {
		Plane &q = planes[p];
		double u1 = -1e9, v1 = -1e9; q.u0 = q.v0 = 1e9;
		for (int i : list) { q.u0 = std::min(q.u0, cells[i].lo[0]); q.v0 = std::min(q.v0, cells[i].lo[1]); u1 = std::max(u1, cells[i].hi[0]); v1 = std::max(v1, cells[i].hi[1]); }
		q.nu = (u1 - q.u0) / BIN + 2; q.nv = (v1 - q.v0) / BIN + 2;
		q.bins.resize(q.nu * q.nv);
		for (int i : list) for (int u = (cells[i].lo[0] - q.u0) / BIN; u <= (cells[i].hi[0] - q.u0) / BIN; u++)
			for (int v = (cells[i].lo[1] - q.v0) / BIN; v <= (cells[i].hi[1] - q.v0) / BIN; v++) q.bins[u * q.nv + v].push_back(i);
	}
	for (int i = 0; i < (int)sensors.size(); i++) planes[want(sensors[i].axis, sensors[i].sign, sensors[i].at)].sensors.push_back(i);
	for (const Box &b : boxes) {
		std::array<int, 6> f;
		for (int k = 0; k < 6; k++) f[k] = planeOf(k / 2, k % 2 ? 1 : -1, k % 2 ? b.hi[k / 2] : b.lo[k / 2]);
		facePlane.push_back(f);
	}
}
constexpr int CLASSES = 7;
// Light by what it met first of all things opaque: a plain face by its normal (0-5: x-, x+, y-, y+, z-, z+), flat
// polished metal (6), a metal ball (7), a metal cylinder (8), or nothing yet (9). Record positive roots, maximum absolute
// root score and sum of absolute root scores per history and batch.
const int FIRSTS = 10;
struct Mode {
	double sum = 0, top = 0, absolute = 0, pending = 0;
	struct Landings { double sum = 0, square = 0; long count = 0; } nth[2]; // weights of the first and of the second landings of a photon
	long hits = 0, root = -1;
	int landed = 0;
	void finish() {
		if (pending > 0) hits++;
		top = std::max(top, std::fabs(pending));
		absolute += std::fabs(pending);
		pending = 0;
	}
	void add(long photon, double value, double weight, bool main) {
		if (root != photon) { finish(); root = photon; landed = 0; }
		if (main && landed < 2) { Landings &n = nth[landed++]; n.count++; n.sum += weight; n.square += weight * weight; }
		pending += value;
		sum += value;
	}
};
struct Tally {
	vector<Mode> modes = vector<Mode>(sensors.size() * CLASSES * FIRSTS);
	V total[CLASSES]{};
	vector<V> sensor; // by sensor and class
	vector<V> cell; // direct, Q and returned
	double sent = 0, escaped = 0, absorbed = 0, lost = 0;
	long events = 0, stray = 0, thrice = 0; // `thrice`: photons that forked more than twice
	struct Extra { double first = 0, square = 0; long root = -1, landings = 0; };
	vector<Extra> extra = vector<Extra>(2 * sensors.size()); // first landings of the first and second branch that fork off a photon
	Tally() : sensor(sensors.size() * CLASSES), cell(cells.size() * 3) {}
};
string defect;
// Not physics: what production's diffuse exchange makes of light, letter by letter, to find what sets the two apart.
//   b  the first matte bounce sends out rho whatever the angle
//   g  later gloss leaves as if matte, as much as `gloss=<file>` says (production's own numbers), or else where
//      the surface is dull; it is dropped where it is smooth or of metal
//   p  later light ends at a pane: neither thrown back nor let through
//   s  later light goes straight through glass bodies, and what they throw back is dropped
//   a  matte light leaves from anywhere on production's own patch (`patches=`), not from where it landed; from
//      the part of a patch that lies under another solid it is lost
string d1;
// Production's patches: a corner, two sides, the normal, what it sends out and the number of the patch for each
// triangle. The source `patches` sends that out as if matte, for one flight or with `flights=all` to its end.
struct Patch { V at, u, v, n, sends; double area; int whole; };
vector<Patch> patches;
vector<double> patchPick;
double patchTotal = 0;
bool onward = false;
std::map<std::array<int, 5>, vector<int>> patchNear; // the flat upright ones, by plane and half metre
vector<std::pair<int, int>> patchSpan; // the triangles of each whole patch
V onPatch(const Patch &p, Random &r) {
	double x = r(), y = r();
	if (x + y > 1) x = 1 - x, y = 1 - y;
	return p.at + p.u * x + p.v * y;
}
void readPatches(const string &file) {
	std::ifstream in(file, std::ios::binary);
	double e[16];
	while (in.read((char *)e, sizeof e)) {
		Patch p{{e[0], e[1], e[2]}, {e[3], e[4], e[5]}, {e[6], e[7], e[8]}, unit({e[9], e[10], e[11]}), {e[12], e[13], e[14]}, 0, int(e[15])};
		const V c = cross(p.u, p.v);
		p.area = std::sqrt(dot(c, c)) / 2;
		if (!(p.area > 0)) continue;
		p.sends = p.sends * p.area;
		const int k = patches.size();
		if ((int)patchSpan.size() <= p.whole) patchSpan.resize(p.whole + 1, {k, k});
		if (patchSpan[p.whole].first == patchSpan[p.whole].second) patchSpan[p.whole].first = k;
		patchSpan[p.whole].second = k + 1;
		patches.push_back(p); patchPick.push_back(patchTotal += luma(p.sends));
		for (int axis = 0; axis < 3; axis++) if (std::fabs(p.n[axis]) > .9999) {
			const int a = axis == 0 ? 1 : 0, b = axis == 2 ? 1 : 2;
			const V q = p.at + p.u, s = p.at + p.v;
			for (int i = std::floor(2 * std::min({p.at[a], q[a], s[a]})); i <= std::floor(2 * std::max({p.at[a], q[a], s[a]})); i++)
				for (int j = std::floor(2 * std::min({p.at[b], q[b], s[b]})); j <= std::floor(2 * std::max({p.at[b], q[b], s[b]})); j++)
					patchNear[{axis, p.n[axis] > 0, int(std::lround(p.at[axis] * 1e3)), i, j}].push_back(k);
		}
	}
}
// Another point of the patch that holds `p`, or `p` where there is none.
V elsewhere(V p, V n, Random &r) {
	for (int axis = 0; axis < 3; axis++) if (std::fabs(n[axis]) > .9999) {
		const int a = axis == 0 ? 1 : 0, b = axis == 2 ? 1 : 2;
		const auto near = patchNear.find({axis, n[axis] > 0, int(std::lround(p[axis] * 1e3)), int(std::floor(2 * p[a])), int(std::floor(2 * p[b]))});
		if (near == patchNear.end()) return p;
		for (int k : near->second) {
			const Patch &t = patches[k];
			const V d = p - t.at;
			const double det = t.u[a] * t.v[b] - t.u[b] * t.v[a], x = (d[a] * t.v[b] - d[b] * t.v[a]) / det, y = (t.u[a] * d[b] - t.u[b] * d[a]) / det;
			if (x < -1e-9 || y < -1e-9 || x + y > 1 + 1e-9) continue;
			const auto [from, to] = patchSpan[t.whole];
			double all = 0;
			for (int i = from; i < to; i++) all += patches[i].area;
			double u = r() * all;
			int i = from;
			while (i + 1 < to && (u -= patches[i].area) > 0) i++;
			return onPatch(patches[i], r);
		}
	}
	return p;
}
bool covered(V p) {
	for (const Box &c : boxes) if (p.x > c.lo.x && p.x < c.hi.x && p.y > c.lo.y && p.y < c.hi.y && p.z > c.lo.z && p.z < c.hi.z) return true;
	return false;
}
bool asD1(char what) { return d1.find(what) != string::npos; }

// ---- the walk ----
struct Beam { double density; V o, d; bool aimed; }; // `aimed`: it passes the mouth of a window or a glass body
struct Aim { // straight lines along `d`, spread over the house with more of them through what matters
	V a, b; double u0, v0, u1, v1; V d;
	// A window is aimed at by its mouth in the outer face of the wall: aimed at by its pane, the light
	// that strikes the outer reveal is left to a few heavy photons, and no spread of batches shows it.
	struct Spot { int kind, index; double area, share, at = 0; };
	vector<Spot> spots;
	double wide = .3;
	explicit Aim(V dir) : d(dir) {
		frame(d, a, b);
		u0 = v0 = 1e300; u1 = v1 = -1e300;
		for (int k = 0; k < 8; k++) {
			const V c{k & 1 ? houseHi.x : houseLo.x, k & 2 ? houseHi.y : houseLo.y, k & 4 ? houseHi.z : houseLo.z};
			u0 = std::min(u0, dot(c, a)); u1 = std::max(u1, dot(c, a)); v0 = std::min(v0, dot(c, b)); v1 = std::max(v1, dot(c, b));
		}
		double sum = 0;
		for (int k = 0; k < (int)panes.size(); k++) {
			const Pane &p = panes[k];
			const double middle = (houseLo[p.axis] + houseHi[p.axis]) / 2, in = p.at < middle ? 1 : -1;
			if (d[p.axis] * in <= 1e-9) continue;
			spots.push_back({0, k, (p.hi[0] - p.lo[0]) * (p.hi[1] - p.lo[1]) * std::fabs(d[p.axis]), 0, p.at - .1 * in});
		}
		for (int k = 0; k < (int)bodies.size(); k++) if (bodies[k].kind >= 2) spots.push_back({1, k, PI * bodies[k].r * bodies[k].r, 0});
		for (auto &s : spots) sum += s.area;
		for (auto &s : spots) s.share = (1 - wide) * s.area / sum;
		if (spots.empty()) wide = 1;
	}
	Beam draw(Random &r) const {
		double u = r();
		V p;
		if (u < wide) p = a * (u0 + (u1 - u0) * r()) + b * (v0 + (v1 - v0) * r());
		else {
			u -= wide;
			size_t k = 0;
			while (k + 1 < spots.size() && u >= spots[k].share) u -= spots[k++].share;
			if (spots[k].kind == 0) {
				const Pane &q = panes[spots[k].index];
				const double s = q.lo[0] + (q.hi[0] - q.lo[0]) * r(), t = q.lo[1] + (q.hi[1] - q.lo[1]) * r();
				p = q.axis == 0 ? V{spots[k].at, s, t} : V{s, t, spots[k].at};
			} else {
				const Body &q = bodies[spots[k].index];
				const double g = q.r * std::sqrt(r()), f = 2 * PI * r();
				p = q.c + a * (g * std::cos(f)) + b * (g * std::sin(f));
			}
		}
		const double x = dot(p, a), y = dot(p, b);
		p = a * x + b * y;
		double density = x > u0 && x < u1 && y > v0 && y < v1 ? wide / ((u1 - u0) * (v1 - v0)) : 0;
		bool aimed = false;
		for (const auto &s : spots) {
			if (s.kind == 0) {
				const Pane &q = panes[s.index];
				const V c = p + d * ((s.at - p[q.axis]) / d[q.axis]);
				const double g = q.axis == 0 ? c.y : c.x, h = q.axis == 0 ? c.z : c.y;
				if (g >= q.lo[0] && g <= q.hi[0] && h >= q.lo[1] && h <= q.hi[1]) density += s.share / s.area, aimed = true;
			} else {
				const V c = p - bodies[s.index].c, e = c - d * dot(c, d);
				if (dot(e, e) <= bodies[s.index].r * bodies[s.index].r) density += s.share / s.area, aimed = true;
			}
		}
		return {density, p - d * (dot(p, d) + 200), d, aimed};
	}
};
void walk(const Light &l, Random &r, Tally &t, vector<double> &near, long photon) {
	V o, d, w;
	bool first = true, aimed = true;
	int met = 9;
	if (l.kind == 3) {
		const size_t k = std::upper_bound(patchPick.begin(), patchPick.end(), r() * patchTotal) - patchPick.begin();
		const Patch &p = patches[std::min(k, patches.size() - 1)];
		V a, b;
		frame(p.n, a, b);
		const double s = std::sqrt(r()), f = 2 * PI * r();
		o = onPatch(p, r) + p.n * 1e-9;
		d = a * (s * std::cos(f)) + b * (s * std::sin(f)) + p.n * std::sqrt(1 - s * s);
		w = p.sends * (patchTotal / luma(p.sends));
		if (covered(o + p.n * 1e-6)) { t.sent += luma(w); t.lost += luma(w); return; } // as production loses it
	} else if (l.kind == 1) {
		o = l.at;
		const double z = 1 - 2 * r(), s = std::sqrt(std::max(0., 1 - z * z)), f = 2 * PI * r();
		d = {s * std::cos(f), s * std::sin(f), z};
		w = l.power * (4 * PI);
	} else {
		Beam beam;
		if (l.kind == 0) {
			// Within the disc of the light; every point of it is equally bright.
			const double s = std::sin(l.radius) * std::sqrt(r()), f = 2 * PI * r();
			V a, b;
			frame(l.to, a, b);
			d = (a * (s * std::cos(f)) + b * (s * std::sin(f)) + l.to * std::sqrt(1 - s * s)) * -1;
			// G3 radiance E / solid angle. This draw is uniform in projected
			// area, so divide by its solid-angle density cos(theta)/(pi sin² radius).
			w = l.power * ((1 + std::cos(l.radius)) / (2 * std::sqrt(1 - s * s)));
		} else {
			const int k = std::upper_bound(l.pick.begin(), l.pick.end(), r() * l.total) - l.pick.begin();
			const int j = std::min(k / l.columns, l.rows - 1), i = k % l.columns;
			const double c0 = std::cos(PI * j / l.rows), c1 = std::cos(PI * (j + 1) / l.rows), y = c0 + (c1 - c0) * r(), f = 2 * PI * (i + r()) / l.columns, s = std::sqrt(1 - y * y);
			d = V{s * std::cos(f), y, s * std::sin(f)} * -1;
			w = l.sky[k] * (l.total / luma(l.sky[k]));
		}
		beam = Aim(d).draw(r);
		o = beam.o; d = beam.d; aimed = beam.aimed;
		w = w * (1 / beam.density);
	}
	bool sheet = false, solid = false, broad = false, returned = l.kind == 3, early = false;
	int lanes = 0, step[LANES]{}; // 0 while the light is of three channels
	double amount[LANES], given[LANES]; // `given`: at the start
	auto intoWaves = [&](int n) {
		const int first = r() * STEPS;
		for (lanes = 0; lanes < n; lanes++) { step[lanes] = (first + lanes * STEPS / n) % STEPS; amount[lanes] = dot(w, STEP.parts[step[lanes]]); }
	};
	auto tint = [&](V c) {
		if (!lanes) w = w * c;
		for (int i = 0; i < lanes; i++) amount[i] *= dot(c, STEP.parts[step[i]]);
	};
	auto scale = [&](double k) { w = w * k; for (int i = 0; i < lanes; i++) amount[i] *= k; };
	// The eye response is a spectral factor too. Evaluate it before projecting to RGB.
	auto observed = [&](V response) {
		if (!lanes) return w * response;
		V sum{};
		for (int i = 0; i < lanes; i++) {
			const int k = step[i];
			sum = sum + STEP.colour[k] * (amount[i] * dot(response, STEP.parts[k]));
		}
		return sum * (1. / lanes);
	};
	auto colour = [&] {
		if (!lanes) return w;
		V sum{};
		for (int i = 0; i < lanes; i++) sum = sum + STEP.colour[step[i]] * amount[i];
		return sum * (1. / lanes);
	};
	auto size = [&] {
		if (!lanes) return luma(w);
		double sum = 0;
		for (int i = 0; i < lanes; i++) sum += amount[i];
		return sum / lanes;
	};
	if (waves) intoWaves(LANES);
	const double start = size();
	std::copy(amount, amount + lanes, given);
	auto weight = [&] { // what the light is worth at most to any sensor of light
		if (!lanes) return luma(w);
		double sum = 0;
		for (int i = 0; i < lanes; i++) sum += amount[i] * std::fabs(STEP.luma[step[i]]);
		return sum / lanes;
	};
	auto most = [&](V c) { // the most that a colour keeps of any part of this light
		if (!lanes) return std::max({c.x, c.y, c.z});
		double m = 0;
		for (int i = 0; i < lanes; i++) m = std::max(m, dot(c, STEP.parts[step[i]]));
		return m;
	};
	auto left = [&] { // of any part
		if (!lanes) return size() / start;
		double m = 0;
		for (int i = 0; i < lanes; i++) if (given[i] > 0) m = std::max(m, amount[i] / given[i]);
		return m;
	};
	t.sent += start;
	auto index = [&](const Body &b) { const double um = Steps::at(step[0]) * 1e-3; return b.cauchy > 0 ? b.n + b.cauchy / (um * um) : b.n; };
	int within = -1; // the glass body that the light is in, and the face where it came in
	V came{};
	auto bend = [](V way, V up, double eta) { // eta = n here / n beyond, `up` against the way
		const double k = -dot(way, up), s2 = eta * eta * (1 - k * k);
		return unit(way * eta + up * (eta * k - std::sqrt(1 - s2)));
	};
	// The second of two lobes that both go on, kept until the first has ended.
	struct Fork {
		V o, d, w;
		bool broad, returned;
		int met, lanes, within, branch, step[LANES];
		double amount[LANES], given[LANES];
	};
	vector<Fork> forks;
	int branch = 0, branches = 0;
	auto keepAs = [&](int number) {
		Fork f{o, d, w, broad, returned, met, lanes, within, number, {}, {}, {}};
		std::copy(step, step + LANES, f.step); std::copy(amount, amount + lanes, f.amount); std::copy(given, given + lanes, f.given);
		return f;
	};
	auto resume = [&](const Fork &f) {
		o = f.o; d = f.d; w = f.w; broad = f.broad; returned = f.returned; met = f.met; lanes = f.lanes; within = f.within; branch = f.branch;
		std::copy(f.step, f.step + LANES, step); std::copy(f.amount, f.amount + f.lanes, amount); std::copy(f.given, f.given + f.lanes, given);
	};
	auto fly = [&] {
	for (int turn = 0; turn < 100000; turn++) {
		Hit hit;
		if (within >= 0) {
			const Body &b = bodies[within];
			double a, e; V na, ne;
			if (!span(b, o, d, a, e, na, ne) || !(size() > start * 1e-12)) { t.lost += size(); return; }
			const V at = o + d * e, s = b.sigma * -e;
			const double was = size(), k = dot(d, ne), n = index(b);
			tint({std::exp(s.x), std::exp(s.y), std::exp(s.z)});
			t.absorbed += was - size();
			if (b.glued && ne.y < -.5) { // straight onto what it stands on
				hit = trace(at + V{0, 1e-7, 0}, {0, -1, 0}, near);
				if (hit.kind != WALL) { t.lost += size(); return; }
				o = {at.x, at.y - (hit.t - 1e-7), at.z}; hit.t = 0;
			} else {
				if (r() < interfaceR(k, 1 / n)) { d = d - ne * (2 * k); o = at - ne * 1e-12; }
				else {
					if (b.kind == 3 && ((defect == "no-side-exit" && std::fabs(ne.y) < .5) || (defect == "no-next-side-exit" && std::fabs(dot(ne, came)) < .5))) { t.lost += size(); return; }
					d = bend(d, ne * -1, n); o = at + ne * 1e-9; within = -1;
				}
				continue;
			}
		} else hit = trace(o, d, near);
		t.events++;
		if (first && l.kind == 1 && hit.kind) {
			const double q = hit.t / l.range, f = std::max(0., 1 - q * q * q * q);
			scale(f * f);
			t.absorbed += start * (1 - f * f);
			if (f <= 0) return;
		}
		first = false;
		if (hit.kind == NOTHING) { t.escaped += size(); return; }
		const V p = o + d * hit.t;
		const double c = std::min(1., -dot(d, hit.n));
		const bool open = !l.shadow && !returned; // a lamp without shadows does not pass through glass
		if (hit.kind == PANE) {
			if (returned && asD1('p')) { t.absorbed += size(); return; }
			sheet = true;
			const double f = interfaceR(c, 1.5), back = 2 * f / (1 + f);
			if (r() < back) { d = d + hit.n * (2 * c); o = p + hit.n * 1e-9; }
			else {
				if (open) { t.absorbed += size(); return; }
				const double was = size();
				tint(sheetColour);
				t.absorbed += was - size();
				o = p - hit.n * 1e-9;
			}
			continue;
		}
		if (hit.kind == BODY && bodies[hit.index].kind >= 2) {
			const Body &b = bodies[hit.index];
			if (open) { t.absorbed += size(); return; }
			if (returned && asD1('s')) {
				double a, e; V na, ne;
				if (!span(b, o, d, a, e, na, ne)) { t.lost += size(); return; }
				const double was = size(), n = index(b);
				const V s = b.sigma * (a - e);
				tint({std::exp(s.x), std::exp(s.y), std::exp(s.z)});
				scale(b.glued && ne.y < -.5 ? 0 : (1 - interfaceR(c, n)) * (1 - interfaceR(dot(d, ne), 1 / n)));
				t.absorbed += was - size();
				if (!(size() > start * 1e-12)) return;
				o = o + d * e + ne * 1e-9;
				continue;
			}
			solid = true;
			if (!broad && !returned) early = true;
			if (b.cauchy > 0 && !lanes) { intoWaves(1); given[0] = amount[0]; }
			else if (b.cauchy > 0 && lanes > 1) { // one wavelength goes on: by what each is worth, so that the light is worth no more than before / .9
				double all = 0, before = 0, u = r(), chance[LANES], was = size();
				for (int i = 0; i < lanes; i++) { all += chance[i] = amount[i] * std::fabs(STEP.luma[step[i]]); before += given[i] * std::fabs(STEP.luma[step[i]]); }
				for (int i = 0; i < lanes; i++) chance[i] = (all > 0 ? .9 * chance[i] / all : .9 / lanes) + .1 / lanes;
				int k = 0;
				while (k + 1 < lanes && u >= chance[k]) u -= chance[k++];
				const double up = 1 / (lanes * chance[k]);
				step[0] = step[k]; amount[0] = amount[k] * up; given[0] = given[k] * up;
				// Roulette may raise `amount` to a tenth of `given`, which any value leaves unbiased. So that too is kept to the mean / .9.
				if (const double l = std::fabs(STEP.luma[step[0]]); given[0] * l * .9 * lanes > before) given[0] = before / (.9 * lanes * l);
				lanes = 1;
				t.lost += was - size();
			}
			const double n = index(b);
			if (r() < interfaceR(c, n)) { d = d + hit.n * (2 * c); o = p + hit.n * 1e-9; continue; }
			d = bend(d, hit.n, 1 / n);
			o = p; within = hit.index; came = hit.n;
			continue;
		}
		const Matter &m = palette[hit.kind == WALL ? boxes[hit.index].face[hit.face] : bodies[hit.index].matter];
		// The defect: a narrow dark place left out of the receivers, between the mirror and its wall.
		const bool hidden = defect == "hide-sliver" && hit.kind == WALL && hit.n.x < -.5 && std::fabs(p.x - 13.9) < 1e-6 && p.y > .9 && p.y < 2.4 && p.z > 2.2 && p.z < 3.2;
		if (hit.kind == WALL && m.receives && !hidden) {
			const int kind = returned ? (early ? 6 : 4) : broad ? (early ? 5 : 3) : solid ? 2 : sheet ? 1 : 0;
			const V flux = colour();
			t.total[kind] = t.total[kind] + flux;
			const int pl = facePlane[hit.index][hit.face];
			if (pl >= 0) {
				const int axis = hit.face / 2;
				const double u = axis == 0 ? p.y : p.x, v = axis == 2 ? p.y : p.z;
				const Plane &q = planes[pl];
				for (int s : q.sensors) {
					const Sensor &e = sensors[s];
					if (u < e.lo[0] || u >= e.hi[0] || v < e.lo[1] || v >= e.hi[1]) continue;
					V got = flux;
					if (e.eye) { // what the surface sends on toward an eye, by lobe: radiance over the sensor's area
						const V way = unit(e.to - p), h = unit(way - d);
						const double x = dot(way, hit.n), k = dot(way, h), z = dot(h, hit.n), a2 = m.alpha * m.alpha, q = z * z * (a2 - 1) + 1;
						if (!(x > 0) || trace(p + hit.n * 1e-9, way, near).t < std::sqrt(dot(e.to - p, e.to - p))) continue;
						if (e.eye == 1) got = observed(m.under) * ((m.eta > 0 ? m.at(c) * m.at(x) : 1) / PI);
						else if (m.eta <= 0) got = {};
						else {
							const double g = a2 / (PI * q * q) / (1 + smithL(c, m.alpha) + smithL(x, m.alpha)) / (4 * c * x), rise = std::pow(1 - k, 5), f = m.metal == 0 ? interfaceR(k, m.eta) : 0;
							got = observed(m.metal == 0 ? V{f, f, f} : m.f0 * (1 - rise) + V{rise, rise, rise}) * g;
						}
					}
					if (!aimed) t.stray++;
					if (branch == 1 || branch == 2) if (Tally::Extra &x = t.extra[2 * s + branch - 1]; x.root != photon) { x.root = photon; x.landings++; x.first += weight(); x.square += weight() * weight(); }
					t.sensor[s * CLASSES + kind] = t.sensor[s * CLASSES + kind] + got;
					if (luma(got) != 0) t.modes[(s * CLASSES + kind) * FIRSTS + met].add(photon, luma(got), weight(), !branch);
					if (defect == "direct-twice" && kind == 0) { // counted again, as if it came through a sheet
						t.sensor[s * CLASSES + 1] = t.sensor[s * CLASSES + 1] + got;
						if (luma(got) != 0) t.modes[(s * CLASSES + 1) * FIRSTS + met].add(photon, luma(got), weight(), !branch);
					}
				}
				if (q.nu) {
					const int a = (u - q.u0) / BIN, b = (v - q.v0) / BIN;
					if (u >= q.u0 && v >= q.v0 && a < q.nu && b < q.nv) for (int i : q.bins[a * q.nv + b])
						if (u >= cells[i].lo[0] && u < cells[i].hi[0] && v >= cells[i].lo[1] && v < cells[i].hi[1]) {
							V &sum = t.cell[3 * i + (kind == 0 ? 0 : kind == 4 || kind == 6 ? 2 : 1)];
							sum = sum + flux;
							break;
						}
				}
			}
		}
		if (m.black || (l.kind == 3 && !onward)) { t.absorbed += size(); return; }
		if (met == 9) {
			if (hit.kind == BODY) met = 7 + bodies[hit.index].kind;
			else if (m.metal > .5) met = 6;
			else for (int x = 0; x < 3; x++) if (std::fabs(hit.n[x]) > .5) met = 2 * x + (hit.n[x] > 0);
		}
		if (defect == "no-metal-first" && m.metal > .5 && !returned && !broad) { t.lost += size(); return; } // what reverse seldom finds
		// Both lobes are drawn. Each goes on with the chance of what it keeps, or more where that leaves some to spare.
		V a, b;
		frame(hit.n, a, b);
		const V i{-dot(d, a), -dot(d, b), c};
		const double s = std::sqrt(r()), f = 2 * PI * r(), before = size();
		const V dull{s * std::cos(f), s * std::sin(f), std::sqrt(1 - s * s)};
		const bool plain = returned && asD1('g'), whole = asD1('b') && !returned;
		V shine{}, gloss{}, matte = plain ? m.rho + m.later : whole ? m.rho : m.under * (m.albedo.empty() ? 1 : m.at(c) * m.at(dull.z));
		if (m.eta > 0 && !plain) {
			const V h = visibleNormal(i, m.alpha, r(), r());
			const double k = dot(i, h);
			shine = h * (2 * k) - i;
			if (shine.z > 0) {
				const double shade = (1 + smithL(c, m.alpha)) / (1 + smithL(c, m.alpha) + smithL(shine.z, m.alpha)), rise = std::pow(1 - k, 5);
				if (m.metal == 0) { const double g = interfaceR(k, m.eta); gloss = {g, g, g}; }
				else gloss = m.f0 * (1 - rise) + V{rise, rise, rise};
				gloss = gloss * shade;
			}
		}
		double toGloss = most(gloss), toMatte = most(matte);
		const double both = toGloss + toMatte;
		if (!(both > 0)) { t.lost += before; return; }
		if (both < 1) { toGloss /= both; toMatte /= both; }
		const double pick = r();
		const bool glossy = pick < toGloss, dim = pick >= 1 - toMatte;
		auto leave = [&](V e, V keep, bool from) { // false where the light ends
			tint(keep);
			d = unit(a * e.x + b * e.y + hit.n * e.z);
			o = p + hit.n * (within >= 0 ? GAP + 1e-9 : 1e-9);
			if (from) {
				const V to = elsewhere(p, hit.n, r);
				if (covered(to + hit.n * 1e-6)) return false;
				o = to + hit.n * 1e-9;
			}
			// Weak light goes on now and then, with the strength of all that stopped.
			const double rest = left();
			if (rest < .1) {
				const double stay = std::max(rest / .1, .02);
				if (!(rest > 0) || r() >= stay) return false;
				scale(1 / stay);
			}
			return true;
		};
		if (dim) {
			const Fork was = keepAs(branch);
			returned = true;
			const bool on = leave(dull, matte * (1 / toMatte), asD1('a'));
			if (!glossy) { t.lost += before - (on ? size() : 0); if (!on) return; continue; }
			if (on) { forks.push_back(keepAs(++branches)); t.lost -= size(); if (branches == 3) t.thrice++; }
			resume(was);
		} else if (!glossy) { t.lost += before; return; }
		broad = true;
		const bool on = leave(shine, gloss * (1 / toGloss), false);
		t.lost += before - (on ? size() : 0);
		if (!on) return;
	}
	t.lost += size(); // still under way after 100,000 turns
	};
	fly();
	while (!forks.empty()) {
		const Fork f = forks.back();
		forks.pop_back();
		resume(f);
		fly();
	}
}
// The most that a photon of this light can be worth to a sensor as it starts, by what `walk` draws. The light of a sun or sky
// gets into a room through the mouth of a window only: the house is a box, so what its outside throws back is gone for good.
// `aimed` checks that. Such beams are drawn with a density of at least .7 over all mouths and bodies as the light sees them.
double strongest(const Light &l) {
	// The mean over the wavelengths that go together, at its most over all that can be drawn, and once / .9 where glass keeps one.
	auto seen = [](V c) {
		double m = 0;
		for (int i = 0; i < STEPS / LANES; i++) {
			double sum = 0;
			for (int k = 0; k < LANES; k++) sum += dot(c, STEP.parts[i + k * STEPS / LANES]) * std::fabs(STEP.luma[i + k * STEPS / LANES]);
			m = std::max(m, sum / LANES);
		}
		return m / .9;
	};
	if (l.kind == 1) return seen(l.power) * 4 * PI;
	double glass = 0, round = 0, side[2] = {};
	for (const Pane &p : panes) {
		const double a = (p.hi[0] - p.lo[0]) * (p.hi[1] - p.lo[1]);
		side[p.axis == 2] += a;
	}
	for (const Body &b : bodies) if (b.kind >= 2) round += PI * b.r * b.r;
	if (l.kind == 0) glass = side[0] * std::min(1., std::fabs(l.to.x) + l.radius) + side[1] * std::min(1., std::fabs(l.to.z) + l.radius);
	else glass = std::hypot(side[0], side[1]); // the most over all directions
	const double beam = (glass + round) / .7;
	if (l.kind == 0) return seen(l.power) * beam * (1 + std::cos(l.radius)) / (2 * std::cos(l.radius));
	double m = 0;
	for (const V &c : l.sky) if (luma(c) > 0) m = std::max(m, seen(c * (l.total / luma(c))));
	return m * beam;
}
// The most that a surface sends on, of any part of the light from any side, by what `walk` draws: never less than the truth.
// The gloss is F * shade over the unit square of its two draws. F falls with k, shade grows with the cosine out and falls with
// the cosine in, so each cell of (cosine in, draw, draw) is worth at most its F at the least k and its shade at the greatest
// cosine out, by interval arithmetic; a cell whose bound is loose is cut in eight. The matte part is exact: its table is linear
// between nodes. `slack` pays for the rounding of the sums.
//
// Rounding. IEEE rounds + - * / and sqrt to the nearest number, so one step outward (`dn`, `up`) after each contains the truth. That
// holds where numbers nearly cancel or a root is taken near zero too, as near grazing, where an error of 1e-16 under a root becomes
// 1e-8: it widens the interval, and is never left out. Where only positive numbers are added and divided (`wz`, `steep`), a relative
// 1e-14 is kept, over 40 roundings for some ten; for the cosine an absolute 1e-15, over 4 roundings. What stays unrounded is F and
// the shade at a given end, and sums. Both lie in [0, 1]. Their only differences are of numbers up to 3, over sums of at least 1/3 in F
// (index above 1, so the root in it stays off zero) and at least 1 in the shade, so each is off by less than 1e-13. The weights of cells
// are powers of two, exact, and add up to 1, so all cells together are off by no more, plus 20 levels of sums at 1e-16 each. The matte
// part is a few hundred positive terms, off by less than 1e-12. Together that is below 1e-11, a hundredth of `slack`.
struct Span { double lo, hi; };
static double dn(double x) { return std::nextafter(x, -1e300); }
static double up(double x) { return std::nextafter(x, 1e300); }
static Span mul(Span a, Span b) { const double p[4] = {a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi}; return {dn(*std::min_element(p, p + 4)), up(*std::max_element(p, p + 4))}; }
static Span add(Span a, Span b) { return {dn(a.lo + b.lo), up(a.hi + b.hi)}; }
static Span rest(Span a) { return {dn(1 - a.hi), up(1 - a.lo)}; }
static Span root(Span a) { return {std::max(0., dn(std::sqrt(std::max(0., a.lo)))), up(std::sqrt(std::max(0., a.hi)))}; }
// The clear coat's F must fall as the cosine rises. It does for an index up to 3.6; here it is 1.5.
static double glossMost(const Matter &m, double top, Span c, double u0, double u1, double v0, double v1, int deep, double &least) {
	const double a = m.alpha, loose = 1e-14;
	const Span aa{a, a}, s = root(rest(mul(c, c)));
	auto wz = [&](double x) { return x / std::sqrt(a * a * (1 - x * x) + x * x); };
	const Span w{wz(c.lo) * (1 - loose), std::min(1., wz(c.hi) * (1 + loose))}, x = root(rest(mul(w, w))), one = add({1, 1}, w);
	const Span z = rest(mul({v0, v1}, one)); // of the point on the sphere
	const double far = std::max(std::fabs(z.lo), std::fabs(z.hi)), near = z.lo > 0 ? z.lo : z.hi < 0 ? -z.hi : 0;
	const Span r = root(rest(mul({near, far}, {near, far}))), turn{std::cos(2 * PI * u1) - 1e-15, std::cos(2 * PI * u0) + 1e-15}; // half a turn
	const Span hx = add(mul(r, turn), x), hz = mul({1 - v1, 1 - v0}, one); // the draws end on binary fractions: exact
	const Span flat = add(add(mul(r, r), mul(x, x)), mul(mul(r, x), {2 * turn.lo, 2 * turn.hi})); // hx² + hy²
	// k = (a s hx + c hz) / n and cos = hz / n, n² = a² flat + hz²
	const Span over = add(mul(mul(aa, s), hx), mul(c, hz)), n = root(add(mul(mul(aa, aa), {std::max(0., flat.lo), std::max(0., flat.hi)}), mul(hz, hz)));
	const double kl = std::clamp(n.hi > 0 ? dn(over.lo / n.hi) : 0., 0., 1.), kh = std::clamp(n.lo > 0 ? up(over.hi / n.lo) : 1., 0., 1.);
	auto steep = [&](double h, double f) { return h <= 0 ? 0. : h / std::sqrt(h * h + a * a * std::max(0., f)); };
	const double zh = std::min(1., up(2 * kh * steep(hz.hi, flat.lo) * (1 + loose) - c.lo)), zl = dn(2 * kl * steep(hz.lo, flat.hi) * (1 - loose) - c.hi);
	auto worth = [&](double k, double in, double out) {
		if (out <= 0) return 0.;
		const double rise = std::pow(1 - k, 5), f = m.metal == 0 ? interfaceR(k, m.eta) : top * (1 - rise) + rise;
		return in <= 0 ? f : f * (1 + smithL(in, a)) / (1 + smithL(in, a) + smithL(out, a));
	};
	const double high = worth(kl, c.lo, zh), low = worth(kh, c.hi, zl), size = (u1 - u0) * 2 * (v1 - v0);
	if (deep > 0 && (high - low) * size > (c.hi < .02 ? 4e-7 : 1e-6)) {
		const double um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
		return glossMost(m, top, c, u0, um, v0, vm, deep - 1, least) + glossMost(m, top, c, um, u1, v0, vm, deep - 1, least)
			+ glossMost(m, top, c, u0, um, vm, v1, deep - 1, least) + glossMost(m, top, c, um, u1, vm, v1, deep - 1, least);
	}
	least += low * size;
	return high * size;
}
double sends(const Matter &m, double *truth = nullptr) {
	const double u = std::max({m.under.x, m.under.y, m.under.z}), top = std::max({m.f0.x, m.f0.y, m.f0.z}), slack = 1e-9;
	if (m.eta <= 0) return u;
	if (m.metal >= 1) return 1;
	const int n = m.albedo.size() - 1;
	double mean = 0, most = 0, best = 0;
	for (int i = 0; i < n; i++) { const double p = m.node(i), q = m.node(i + 1), x = (p + q) / 2; mean += (q - p) * (p * m.albedo[i] + 4 * x * m.at(x) + q * m.albedo[i + 1]) / 3; } // Simpson, exact here
	vector<double> cuts{0};
	for (double c = m.alpha * 1e-3; c < 1; c += std::min(c * .04, .005)) cuts.push_back(c);
	for (int i = 1; i <= n; i++) cuts.push_back(m.node(i));
	std::sort(cuts.begin(), cuts.end());
	for (size_t i = 0; i + 1 < cuts.size(); i++) {
		const Span c{cuts[i], cuts[i + 1]};
		if (!(c.hi > c.lo)) continue;
		double low = 0;
		const double g = glossMost(m, top, c, 0, .5, 0, 1, 10, low), t0 = m.at(c.lo), t1 = m.at(c.hi);
		most = std::max(most, g + u * mean * std::max(t0, t1)); best = std::max(best, low + u * mean * std::min(t0, t1));
	}
	if (truth) *truth = best;
	return most + slack;
}

int main(int argc, char **argv) {
	if (argc < 7) { std::cerr << "forward <room> <source|all> <photons per batch> <batches> <seed> <out>\n"; return 1; }
	const string room = argv[1], which = argv[2], out = argv[6];
	const long photons = std::atof(argv[3]);
	const int batches = std::atoi(argv[4]);
	const uint64_t seed = std::strtoull(argv[5], nullptr, 10);
	int threads = 8;
	bool clear = false;
	for (int i = 7; i < argc; i++) {
		const string a = argv[i], key = a.substr(0, a.find('=')), value = a.substr(a.find('=') + 1);
		if (key == "threads") threads = std::stoi(value);
		if (key == "defect") defect = value;
		if (key == "colour") waves = value == "waves";
		if (key == "d1") d1 = value;
		if (key == "flights") onward = value == "all";
		if (key == "gloss") {
			std::ifstream in(value);
			string id; V g;
			while (in >> id >> g.x >> g.y >> g.z) glosses[id] = g;
		}
		if (key == "patches") readPatches(value);
		if (key == "contact") glued = value == "glued";
		if (key == "clear") clear = true; // glass that keeps all light and walls that take all of it
		if (key == "sensors") {
			std::ifstream in(value);
			string line;
			while (std::getline(in, line)) {
				if (line.empty() || line[0] == '#') continue;
				std::istringstream s(line);
				Sensor e;
				s >> e.name >> e.axis >> e.sign >> e.at >> e.lo[0] >> e.lo[1] >> e.hi[0] >> e.hi[1];
				if (s >> e.to.x >> e.to.y >> e.to.z) { e.eye = 1; e.name += ".matte"; sensors.push_back(e); e.eye = 2; e.name.replace(e.name.size() - 5, 5, "gloss"); }
				sensors.push_back(e);
			}
		}
		if (key == "cells") {
			std::ifstream in(value, std::ios::binary);
			double row[7];
			while (in.read((char *)row, sizeof row)) cells.push_back({int(row[0]), int(row[1]), row[2], {row[3], row[4]}, {row[5], row[6]}});
		}
	}
	readInputs(room);
	if (which == "patches") { lights.clear(); Light l; l.id = "patches"; l.kind = 3; lights.push_back(l); }
	if (room == "gallery") gallery(); else if (room == "hall") hall(); else east();
	if (clear) {
		sheetColour = {1, 1, 1};
		for (Body &b : bodies) b.sigma = {}, b.cauchy = 0;
		for (Matter &m : palette) m.black = true;
	}
	packBoxes();
	placeCells();
	if (which == "audit") { // rays from stdin as `ox oy oz dx dy dz`, hits to stdout
		vector<double> near(boxes.size());
		V o, d;
		while (scanf("%lf %lf %lf %lf %lf %lf", &o.x, &o.y, &o.z, &d.x, &d.y, &d.z) == 6) {
			const Hit h = trace(o, d, near);
			const Matter *m = h.kind == WALL ? &palette[boxes[h.index].face[h.face]] : h.kind == BODY && bodies[h.index].kind < 2 ? &palette[bodies[h.index].matter] : nullptr;
			bool within = false;
			for (const Box &b : boxes) within |= o.x > b.lo.x && o.x < b.hi.x && o.y > b.lo.y && o.y < b.hi.y && o.z > b.lo.z && o.z < b.hi.z;
			for (const Body &b : bodies) { double t0, t1; V a, e; within |= span(b, o, d, t0, t1, a, e) && t0 < 0 && t1 > 0; }
			printf("%d %.12g %.9g %.9g %.9g %.9g %.9g %d\n", h.kind, h.kind ? h.t : -1, h.n.x, h.n.y, h.n.z, m ? m->rho.y : h.kind == PANE ? -2. : -3., m ? m->f0.y : 0., within);
		}
		return 0;
	}
	for (size_t s = 0; s < lights.size(); s++) {
		const Light &l = lights[s];
		if (which != "all" && which != l.id) continue;
		std::ofstream log(out + "." + l.id + ".batches");
		log.precision(12);
		std::ofstream modes(out + "." + l.id + ".modes");
		modes.precision(12);
		std::ofstream bounds(out + "." + l.id + ".bounds");
		bounds.precision(12);
		const bool bounded = waves && defect.empty() && d1.empty() && l.kind != 3;
		// What each kind of surface sends on. Light that lands comes back at most `back` strong only if none sends on more than it gets.
		static std::map<const Matter *, double> known;
		static bool passive = true;
		if (bounded && known.empty()) {
			vector<std::thread> team;
			for (const Matter &m : palette) known[&m] = 0;
			for (auto &[m, most] : known) {
				if (int(team.size()) == std::max(1, threads)) { for (auto &x : team) x.join(); team.clear(); }
				team.emplace_back([m = m, &most = most] { most = sends(*m); });
			}
			for (auto &x : team) x.join();
			for (auto &[m, most] : known) passive &= most <= 1;
		}
		const double worth = bounded ? strongest(l) : 0;
		if (bounded) for (const Sensor &e : sensors) {
			// photons, the most that one is worth, the most that the surface sends back, the most that the eye gets of it (-1: no bound)
			double back = 0, eye = e.eye || !passive ? -1 : 1;
			bool lies = false;
			for (size_t i = 0; i < boxes.size(); i++) for (int f = 2 * e.axis + (e.sign > 0), k = 0; k < 1; k++) {
				const Box &q = boxes[i];
				const int x = e.axis == 0 ? 1 : 0, y = e.axis == 2 ? 1 : 2;
				if (std::fabs((e.sign > 0 ? q.hi : q.lo)[e.axis] - e.at) > 1e-6 || q.hi[x] <= e.lo[0] || q.lo[x] >= e.hi[0] || q.hi[y] <= e.lo[1] || q.lo[y] >= e.hi[1]) continue;
				const Matter &m = palette[q.face[f]];
				lies = true;
				back = std::max(back, known.at(&m));
				if (e.eye == 1 && passive) {
					double top = 1;
					for (double v : m.albedo) top = std::max(top, v);
					eye = std::max(eye, std::max({m.under.x, m.under.y, m.under.z}) * top * top / PI);
				}
			}
			if (!lies) { std::cerr << e.name << ": on no surface, so nothing bounds it\n"; std::exit(1); }
			bounds << "cap " << e.name << ' ' << batches * photons << ' ' << worth << ' ' << back << ' ' << eye << '\n';
		}
		vector<V> sum(cells.size() * 3);
		vector<double> square(cells.size() * 3);
		std::mutex gate;
		std::atomic<int> next{0};
		vector<std::thread> team;
		for (int k = 0; k < threads; k++) team.emplace_back([&] {
			vector<double> near(boxes.size());
			for (int b; (b = next++) < batches;) {
				Random r(seed * 1000003 + s * 7919 + b * 104729ull + 0xF0);
				Tally t;
				for (long i = 0; i < photons; i++) walk(l, r, t, near, i);
				const double per = 1. / photons;
				std::lock_guard hold(gate);
				for (size_t i = 0; i < t.cell.size(); i++) { const V v = t.cell[i] * per; sum[i] = sum[i] + v; square[i] += luma(v) * luma(v); }
				auto row = [&](const string &name, const V *v) {
					log << b << ' ' << name;
					for (int c = 0; c < CLASSES; c++) log << ' ' << v[c].x * per << ' ' << v[c].y * per << ' ' << v[c].z * per;
					log << '\n';
				};
				if (t.stray && room != "east") { // `east` has no walls: there the beam may pass outside
					std::cerr << l.id << ": light of a beam past every window\n"; std::exit(1);
				}
				row("all", t.total);
				for (size_t i = 0; i < sensors.size(); i++) row(sensors[i].name, &t.sensor[i * CLASSES]);
				for (size_t i = 0; i < t.modes.size(); i++) {
					Mode &m = t.modes[i];
					m.finish();
					if (!m.absolute) continue;
					if (bounded) bounds << b << ' ' << sensors[i / FIRSTS / CLASSES].name << ' ' << i / FIRSTS % CLASSES << ' ' << i % FIRSTS;
					if (bounded) { for (const auto &n : m.nth) bounds << ' ' << n.sum * per << ' ' << n.square * per << ' ' << n.count; bounds << '\n'; }
					modes << b << ' ' << sensors[i / FIRSTS / CLASSES].name << ' ' << i / FIRSTS % CLASSES << ' ' << i % FIRSTS << ' ' << m.sum * per << ' ' << m.hits << ' ' << m.top * per << ' ' << m.absolute * per << '\n';
				}
				if (bounded) for (size_t i = 0; i < sensors.size(); i++) {
					bounds << "fork " << sensors[i].name << ' ' << b;
					for (int k = 0; k < 2; k++) { const auto &x = t.extra[2 * i + k]; bounds << ' ' << x.first * per << ' ' << x.square * per << ' ' << x.landings; }
					bounds << ' ' << t.thrice << '\n';
				}
				log << b << " ledger " << t.sent * per << ' ' << t.escaped * per << ' ' << t.absorbed * per << ' ' << t.lost * per << ' ' << double(t.events) / photons << '\n';
			}
		});
		for (auto &x : team) x.join();
		if (!cells.empty()) { // mean of the three parts in RGB, then the standard error of their luma
			std::ofstream bin(out + "." + l.id + ".cells", std::ios::binary);
			vector<float> row(12);
			for (size_t i = 0; i < cells.size(); i++) {
				for (int p = 0; p < 3; p++) {
					const V v = sum[3 * i + p] * (1. / batches);
					const double y = luma(v), e = std::sqrt(std::max(0., square[3 * i + p] / batches - y * y) / std::max(1, batches - 1));
					row[4 * p] = v.x; row[4 * p + 1] = v.y; row[4 * p + 2] = v.z; row[4 * p + 3] = e;
				}
				bin.write((char *)row.data(), 48);
			}
		}
	}
}
