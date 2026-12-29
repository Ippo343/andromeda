// The lamp designer's model (#1144), DOM-free. A document is strips plus shapes in wiring order; the
// firmware's segments are generated from it (docs/subsystems/geometry.md). Coordinates are mm, y up.

import {
    COLORS, TYPES, expand, groupOf, readSegment, setOrOmit, sizeOf, validate,
} from './custom-lamp-logic.js';

// Pins mirror Pinout::boardCanBindStripPin(); test_designer_fixtures.cpp holds them to it.
const BOARDS = {
    esp32_c3_zero: { label: 'ESP32-C3', pins: [1, 2, 4, 5], maxLeds: 600 },
    esp32_s3_zero: { label: 'ESP32-S3', pins: [1, 2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 21], maxLeds: 1000 },
    esp32_wroom: {
        label: 'ESP32-WROOM', pins: [2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 26, 32, 33], maxLeds: 1000,
    },
};
for (const [name, board] of Object.entries(BOARDS)) {
    Object.assign(board, { name, maxStrips: 8, maxBytes: 4096, types: TYPES });
}

const NAMES = { line: 'Straight run', arc: 'Ring or arc', rect: 'Rectangle', matrix: 'Matrix' };
const DEFAULTS = {
    line: { n: 13 }, arc: { a: 360, n: 30 }, rect: { nx: 14, ny: 10 }, matrix: { c: 8, q: 8, g: 17 },
};
// Per kind: the numbers a hint stores after x, y, turn, density and reversed.
// Density `d` is pixels per metre; the field shows the reel's LEDs per metre, `d * group`.
const PARAMS = { line: ['n'], arc: ['n', 'a'], rect: ['nx', 'ny'], matrix: ['c', 'q', 'g'] };
const CODES = { line: 'l', arc: 'a', rect: 'r', matrix: 'm' };
const RANGES = {
    x: [-5000, 5000], y: [-5000, 5000], r: [-360, 360], d: [0.01, 1000], g: [1, 1000], a: [1, 360],
    n: [1, 2000], nx: [1, 2000], ny: [1, 2000], c: [1, 2000], q: [1, 2000],
};
const MAX_SHAPE_LEDS = 2000;
const MAX_LEDS = 10000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round = (v) => Math.sign(v) * Math.round(Math.abs(v)) || 0;
const fix = (v) => Math.round(v * 1e4) / 1e4 || 0;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const turnOf = (deg) => ((round(deg) % 360) + 360) % 360;
const without = (object, ...keys) => Object.fromEntries(Object.entries(object).filter(([k]) => !keys.includes(k)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const radians = (deg) => deg * Math.PI / 180;

// --- shapes -------------------------------------------------------------------

function dim(o) {
    const p = 1000 / o.d;
    if (o.k === 'line') return { w: (o.n - 1) * p, h: 0, n: o.n };
    if (o.k === 'rect') return { w: o.nx * p, h: o.ny * p, n: 2 * (o.nx + o.ny) };
    if (o.k === 'matrix') return { w: (o.c - 1) * p, h: (o.q - 1) * o.g, n: o.c * o.q };
    const w = 2 * (o.a >= 360 ? o.n : Math.max(1, o.n - 1)) * p / radians(Math.min(o.a, 360));
    return { w, h: w, n: o.n };
}

// A point given relative to the shape's centre, turned counter-clockwise and placed.
function place(o, [x, y]) {
    const c = Math.cos(radians(o.r));
    const s = Math.sin(radians(o.r));
    return [o.x + x * c - y * s, o.y + x * s + y * c];
}

// The firmware segments of a shape, in wiring order.
function segsOf(o) {
    if (o.raw) return [o.raw];
    const { w, h } = dim(o);
    const hw = w / 2;
    const hh = h / 2;
    const line = (a, b, n) => ({ line: [...place(o, a).map(round), ...place(o, b).map(round), n] });
    if (o.k === 'arc') {
        const full = o.a >= 360;
        const start = turnOf(o.rev && !full ? o.r + o.a : o.r);
        const sweep = Math.min(o.a, 360) * (o.rev ? -1 : 1);
        return [{ arc: [round(o.x), round(o.y), round(hw), start, sweep, o.n] }];
    }
    let runs;
    if (o.k === 'line') {
        runs = [[[-hw, 0], [hw, 0], o.n]];
    } else if (o.k === 'rect') {
        const e = 500 / o.d;  // half a pitch
        runs = [
            [[-hw + e, hh], [hw - e, hh], o.nx], [[hw, hh - e], [hw, -hh + e], o.ny],
            [[hw - e, -hh], [-hw + e, -hh], o.nx], [[-hw, -hh + e], [-hw, hh - e], o.ny],
        ];
    } else {
        runs = Array.from({ length: o.q }, (_, j) => {
            const y = o.q === 1 ? 0 : hh - o.g * j;
            const x = o.c === 1 ? 0 : (j % 2 ? -hw : hw);
            return [[-x, y], [x, y], o.c];
        });
    }
    if (o.rev) runs = runs.reverse().map(([a, b, n]) => [b, a, n]);
    return runs.map(([a, b, n]) => line(a, b, n));
}

// A density that whole millimetres put just off a round number reads as that number.
const tidy = (d) => (Math.abs(d - Math.round(d)) < d / 200 ? Math.round(d) : fix(d));

// A lone segment as a straight run or an arc; `raw` keeps its exact numbers until it is edited.
function fromSeg(segment, group = 1) {
    const { arc, v, n } = readSegment(segment);
    const extra = without(segment, 'line', 'arc');
    const raw = { [arc ? 'arc' : 'line']: [...v] };
    const shape = { k: arc ? 'arc' : 'line', rev: false, raw, ...(Object.keys(extra).length && { extra }) };
    if (arc) {
        const [x, y, radius, start, sweep] = v;
        const a = Math.abs(sweep);
        const rev = sweep < 0;
        const gaps = a >= 360 ? n : Math.max(1, n - 1);
        return {
            ...shape, x, y, n, a, rev, r: turnOf(rev && a < 360 ? start + sweep : start),
            d: radius ? tidy(gaps * 1000 / (radius * radians(a))) : fix(60 / group),
        };
    }
    const [x0, y0, x1, y1] = v;
    const length = Math.hypot(x1 - x0, y1 - y0);
    return {
        ...shape, x: (x0 + x1) / 2, y: (y0 + y1) / 2, n,
        r: fix(Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI),
        d: length && n > 1 ? tidy((n - 1) * 1000 / length) : fix(60 / group),
    };
}

const points = (o) => expand({ strips: [{ segs: segsOf(o) }] })[0];

// Whether the shape can be written at all; the board's limits are reported by problems() instead.
const fits = (o) => dim(o).n <= MAX_SHAPE_LEDS && segsOf(o).every(readSegment);

// Moves a shape; a raw segment is translated whole, so it keeps its exact shape.
function move(o, x, y) {
    if (!o.raw) return { ...o, x: round(x), y: round(y) };
    const dx = round(x - o.x);
    const dy = round(y - o.y);
    const key = o.raw.arc ? 'arc' : 'line';
    const v = [...o.raw[key]];
    for (const i of key === 'arc' ? [0] : [0, 2]) {
        v[i] += dx;
        v[i + 1] += dy;
    }
    return { ...o, x: o.x + dx, y: o.y + dy, raw: { [key]: v } };
}

function change(o, key, value, group = 1) {
    if (key === 'x' || key === 'y') return move(o, key === 'x' ? value : o.x, key === 'y' ? value : o.y);
    const next = { ...o, [key]: key === 'r' ? turnOf(value) : key === 'd' ? fix(value / group) : value };
    delete next.raw;
    return next;
}

function reverse(o) {
    if (!o.raw) return { ...o, rev: !o.rev };
    let raw;
    if (o.raw.arc) {
        const [x, y, radius, start, sweep, n] = o.raw.arc;
        const from = Math.abs(sweep) >= 360 ? start : (start + sweep) % 360;
        raw = { arc: [x, y, radius, from, -sweep, n] };
    } else {
        const [x0, y0, x1, y1, n] = o.raw.line;
        raw = { line: [x1, y1, x0, y0, n] };
    }
    return { ...fromSeg(raw), d: o.d, ...(o.extra && { extra: o.extra }), s: o.s };
}

// The number a field shows.
function shown(o, key, group = 1) {
    if (key === 'd') return Number((o.d * group).toFixed(1));
    if (key === 'r') return turnOf(o.r);
    return round(o[key]);
}

// Typed text as a field value, or null when it is not one.
function parseField(key, text) {
    const pattern = key === 'd' ? /^\d+(\.\d+)?$/ : /^-?\d+$/;
    const value = pattern.test(text) ? Number(text) : NaN;
    const [lo, hi] = (key === 'd' ? [1, 1000] : RANGES[key]) || [];
    return value >= lo && value <= hi ? value : null;
}

// What the UI calls the things it counts.
const unitOf = (group) => (group > 1 ? 'pixels' : 'LEDs');

function fieldsOf(o, group = 1) {
    const out = [['x', 'Centre X, mm'], ['y', 'Centre Y, mm']];
    const count = group > 1 ? 'Pixels' : 'LEDs';
    if (o.k === 'rect') out.push(['nx', `${count} across`], ['ny', `${count} up`]);
    else if (o.k === 'matrix') out.push(['c', 'Columns'], ['q', 'Rows'], ['g', 'Row spacing, mm']);
    else out.push(['n', count]);
    out.push(['d', 'LEDs per metre'], ['r', 'Turn, degrees']);
    if (o.k === 'arc') out.push(['a', 'Arc, degrees']);
    return out;
}

function describe(o, group = 1) {
    const { w, h } = dim(o);
    const size = o.k === 'line' ? `${round(w)} mm long`
        : o.k === 'arc' ? `${round(w)} mm in diameter` : `${round(w)} × ${round(h)} mm`;
    return `${size}, ${(1000 / o.d).toFixed(1)} mm between ${unitOf(group)}`;
}

// --- canvas interaction --------------------------------------------------------

// Centres of the resize and turn handles; z is mm per screen pixel.
function handles(o, z) {
    const { w, h } = dim(o);
    const margin = 14 + 14 * z;
    return {
        size: place(o, [w / 2 + margin, o.k === 'line' ? 0 : -(h / 2 + margin)]),
        turn: place(o, [0, h / 2 + 14 + 26 * z]),
    };
}

const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// What a press at `p` grabs: { mode: 'size' | 'turn' | 'move' | 'pan', index }.
function pick(shapes, selected, p, z, outlines = shapes.map(points)) {
    if (shapes[selected]) {
        const h = handles(shapes[selected], z);
        if (near(h.size, p) < 20 * z) return { mode: 'size', index: selected };
        if (near(h.turn, p) < 20 * z) return { mode: 'turn', index: selected };
    }
    let best = 12 + 12 * z;
    let index = -1;
    outlines.forEach((outline, i) => outline.forEach((q) => {
        const d = near(p, q);
        if (d < best) {
            best = d;
            index = i;
        }
    }));
    return { mode: index < 0 ? 'pan' : 'move', index };
}

// The shape `o`, grabbed at `from`, with the pointer now at `to`. Resizing keeps whole LEDs at the
// density it has.
function drag(mode, o, from, to, snap) {
    const grid = snap ? 10 : 1;
    const snapped = (v) => round(v / grid) * grid;
    if (mode === 'move') return move(o, snapped(o.x + to[0] - from[0]), snapped(o.y + to[1] - from[1]));
    if (mode === 'turn') {
        const step = snap ? 15 : 1;
        const angle = Math.atan2(to[1] - o.y, to[0] - o.x) * 180 / Math.PI - 90;
        const r = turnOf(Math.round(angle / step) * step);
        return r === turnOf(o.r) ? o : change(o, 'r', r);
    }
    const local = (q) => {
        const c = Math.cos(radians(o.r));
        const s = Math.sin(radians(o.r));
        const dx = q[0] - o.x;
        const dy = q[1] - o.y;
        return [Math.abs(dx * c + dy * s), Math.abs(dy * c - dx * s)];
    };
    const a = local(to);
    const b = local(from);
    const k = o.d / 1000;
    const whole = (v, min) => clamp(Math.round(v), min, 1000);
    const size = dim(o);
    const w = Math.max(0, size.w + 2 * (a[0] - b[0]));
    const h = Math.max(0, size.h + 2 * (a[1] - b[1]));
    let next;
    if (o.k === 'line') next = { n: whole(w * k + 1, 1) };
    else if (o.k === 'arc') {
        const across = Math.max(0, size.w + Math.SQRT2 * (Math.hypot(...a) - Math.hypot(...b)));
        next = { n: whole(across / 2 * radians(Math.min(o.a, 360)) * k + (o.a >= 360 ? 0 : 1), 2) };
    } else if (o.k === 'rect') next = { nx: whole(w * k, 1), ny: whole(h * k, 1) };
    else next = { c: whole(w * k + 1, 1), q: whole(h / o.g + 1, 1) };
    if (Object.entries(next).every(([key, v]) => o[key] === v)) return o;
    const out = { ...o, ...next };
    delete out.raw;
    return fits(out) ? out : o;
}

// --- documents -----------------------------------------------------------------

// A shape as the designer creates it, centred on (x, y) snapped to 10 mm.
function newShape(k, strip, at, like, group = 1) {
    const reel = like ? Math.round(like.d * group) || 60 : 60;
    const centre = (v) => clamp(round(v / 10) * 10, -4000, 4000);  // a view panned far away
    return {
        s: strip, k, x: centre(at[0]), y: centre(at[1]), r: 0, d: fix(clamp(reel, 1, 1000) / group), rev: false,
        ...DEFAULTS[k],
    };
}

const shapesOf = (doc, strip) => doc.shapes.filter((o) => o.s === strip);

const encode = (o) => (o.raw ? ['s']
    : [CODES[o.k], fix(o.x), fix(o.y), fix(o.r), fix(o.d), o.rev ? 1 : 0, ...PARAMS[o.k].map((key) => o[key])]);

// The shapes a strip's hints describe, or null unless they regenerate exactly its segments.
function decode(hints, segs, group) {
    if (!Array.isArray(hints) || !hints.length) return null;
    const shapes = [];
    let at = 0;
    for (const hint of hints) {
        if (!Array.isArray(hint)) return null;
        let shape;
        if (hint[0] === 's') {
            if (at >= segs.length) return null;
            shape = fromSeg(segs[at++], group);
        } else {
            const k = Object.keys(CODES).find((key) => CODES[key] === hint[0]);
            if (!k) return null;
            const [, x, y, r, d, rev, ...rest] = hint;
            const values = { x, y, r, d, ...Object.fromEntries(PARAMS[k].map((key, i) => [key, rest[i]])) };
            const whole = (key) => ['x', 'y', 'r', 'd'].includes(key) || Number.isInteger(values[key]);
            const ok = hint.length === 6 + PARAMS[k].length && Object.entries(values).every(([key, v]) =>
                typeof v === 'number' && v >= RANGES[key][0] && v <= RANGES[key][1] && whole(key));
            if (!ok) return null;
            shape = { k, rev: rev === 1, ...values };
            if (dim(shape).n > MAX_SHAPE_LEDS) return null;
            const made = segsOf(shape);
            if (!same(made, segs.slice(at, at + made.length))) return null;
            at += made.length;
        }
        shapes.push(shape);
    }
    return at === segs.length ? shapes : null;
}

// Takes a usable() definition.
function fromDefinition(definition) {
    const doc = {
        name: typeof definition.name === 'string' ? definition.name : 'Custom',
        mA: Number.isInteger(definition.mA) ? definition.mA : 500,
        extra: without(definition, 'v', 'name', 'mA', 'layout', 'strips'),
        strips: [],
        shapes: [],
    };
    definition.strips.forEach((strip, s) => {
        doc.strips.push({
            // A file may hold anything here; validate() rejects what is left.
            pin: typeof strip.pin === 'number' ? strip.pin : -1,
            order: typeof strip.order === 'string' ? strip.order : 'GRB',
            color: s, extra: without(strip, 'pin', 'order', 'segs', 'designer'),
        });
        const group = groupOf(definition);
        const shapes = decode(strip.designer, strip.segs, group) || strip.segs.map((seg) => fromSeg(seg, group));
        for (const shape of shapes) doc.shapes.push({ ...shape, s });
    });
    return doc;
}

// Surface when the lamp has a matrix, or there are LEDs all through the middle of the box around them.
function layoutOf(doc, strips) {
    if (strips.length && strips.every((_, s) => doc.strips[s].extra.auto === true)) return 'perimeter';
    if (doc.shapes.some((o) => o.k === 'matrix')) return 'surface';
    const all = strips.flat();
    if (!all.length) return 'perimeter';
    const xs = all.map((p) => p[0]);
    const ys = all.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    const w = Math.max(...xs) - x0;
    const h = Math.max(...ys) - y0;
    if (Math.min(w, h) < Math.max(50, Math.max(w, h) / 10)) return 'perimeter';
    const cell = (v, from, span) => Math.min(4, Math.floor((v - from) / span * 5));
    const inner = (i) => i > 0 && i < 4;
    const filled = new Set(all.map(([x, y]) => [cell(x, x0, w), cell(y, y0, h)])
        .filter(([i, j]) => inner(i) && inner(j)).map(String));
    return filled.size >= 8 ? 'surface' : 'perimeter';  // of the 9 inner cells
}

// The document at `group` LEDs per pixel: the same pixel counts and LEDs per metre, so the shapes
// change size. Null when one no longer fits.
function regroup(doc, group) {
    const from = groupOf(doc.extra);
    if (group === from) return doc;
    const shapes = doc.shapes.map((o) => {
        const next = { ...o, d: fix(Math.round(o.d * from * 100) / 100 / group) };
        delete next.raw;
        return next;
    });
    if (!shapes.every(fits)) return null;
    const extra = { ...doc.extra };
    setOrOmit(extra, 'group', group, 1);
    return { ...doc, extra, shapes };
}

// The firmware's JSON for a document. `hinted` is false when the hints had to be left out to fit.
function toDefinition(doc, maxBytes = 4096) {
    const strips = doc.strips.map((strip, s) => {
        const shapes = shapesOf(doc, s);
        const segs = shapes.flatMap((o) => segsOf(o).map((seg) => ({ ...seg, ...o.extra })));
        const out = { pin: strip.pin, order: strip.order, ...strip.extra, segs };
        const hints = shapes.map(encode);
        if (shapes.some((o) => !o.raw) && decode(hints, segs)) out.designer = hints;
        return out;
    });
    const definition = {
        v: 1, name: doc.name, mA: doc.mA,
        layout: layoutOf(doc, strips.map((s) => (s.segs.length ? expand({ strips: [s] })[0] : []))),
        ...doc.extra, strips,
    };
    let hinted = true;
    if (sizeOf(definition) > maxBytes && strips.some((s) => s.designer)) {
        for (const strip of strips) delete strip.designer;
        hinted = false;
    }
    return { definition, hinted };
}

const countOf = (doc, strip) => shapesOf(doc, strip).reduce((sum, o) => sum + dim(o).n, 0);
const totalOf = (doc) => doc.strips.reduce((sum, _, s) => sum + countOf(doc, s), 0);

// What keeps the lamp from being saved, as [{ message, strip }] (strip -1 for none).
function problems(doc, board) {
    if (!doc.strips.length) return [{ message: 'Add a strip', strip: -1 }];
    const empty = doc.strips.flatMap((_, s) => (countOf(doc, s) ? [] : [{
        message: `Strip ${s + 1}: add a shape, or delete the strip`, strip: s,
    }]));
    if (empty.length) return empty;
    if (totalOf(doc) > MAX_LEDS) return [{ message: 'Too many LEDs', strip: -1 }];
    const problem = validate(toDefinition(doc, board.maxBytes).definition, board);
    return problem ? [problem] : [];
}

// The board a `load` message describes, or null when it does not.
function readBoard(board) {
    const whole = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
    if (!isObject(board) || typeof board.name !== 'string' || !Array.isArray(board.pins)) return null;
    const { pins, maxLeds, maxStrips, maxBytes } = board;
    if (!pins.length || pins.length > 64 || !pins.every((p) => whole(p, 255))) return null;
    if (!whole(maxLeds, 100000) || !whole(maxStrips, 64) || !whole(maxBytes, 1e6)) return null;
    const known = BOARDS[board.name.replace(/_v\d+$/, '')];
    // Absent from a lamp that cannot drive anything but WS2812 at 5 V.
    const { types } = board;
    const named = Array.isArray(types) && types.length <= 16 && types.every((t) => typeof t === 'string');
    return {
        name: board.name, label: known ? known.label : board.name.slice(0, 32), pins: [...pins],
        maxLeds, maxStrips, maxBytes, ...(named && types.length && { types: [...types] }),
    };
}

export {
    BOARDS, COLORS, NAMES, change, countOf, describe, dim, drag, fieldsOf, fits, fromDefinition, fromSeg,
    handles, move, newShape, parseField, pick, points, problems, readBoard, regroup, reverse, segsOf, shapesOf,
    shown, toDefinition, totalOf, unitOf,
};
