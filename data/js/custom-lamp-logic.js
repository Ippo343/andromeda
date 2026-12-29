// The custom lamp's definition (#1144), DOM-free and import-free: the designer reuses this file.
// Format: docs/subsystems/geometry.md. Editing functions return a new definition.

const PITCH_MM = 50 / 3;  // 60 LEDs per metre
const MAX_MM = 5000;
const ORDERS = ['GRB', 'RGB', 'RBG', 'GBR', 'BRG', 'BGR'];
const TYPES = ['WS2812', 'WS2811', 'WS2811-400'];
const VOLTS = [5, 12];
const MAX_GROUP = 32;
// Strip colours, on the lamp's page and in the designer.
const COLORS = ['#8fcbff', '#ffb65c', '#d5a6ff', '#7ee07e', '#ff8fc8', '#ffe066', '#5fe0d0', '#ff8a80'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const copy = (d) => JSON.parse(JSON.stringify(d));
const sizeOf = (d) => new Blob([JSON.stringify(d)]).size;
const depth = (v) => (v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v).map(depth)) : 0);
// Halves away from zero, as the firmware rounds; `|| 0` folds -0.
const round = (v) => Math.sign(v) * Math.round(Math.abs(v)) || 0;
const divRound = (num, den) => Math.trunc((num + (num >= 0 ? 1 : -1) * Math.trunc(den / 2)) / den) || 0;

// The segment's numbers, or null when the firmware would refuse it.
function readSegment(segment) {
    if (!isObject(segment)) return null;
    const arc = segment.arc != null;
    if (arc === (segment.line != null)) return null;
    const v = arc ? segment.arc : segment.line;
    if (!Array.isArray(v) || v.length !== (arc ? 6 : 5) || !v.every((x) => x === (x | 0))) return null;  // int32, as the firmware reads
    const n = v[v.length - 1];
    const inRange = (mm) => Math.abs(mm) <= MAX_MM;
    if (n < 1) return null;
    if (!arc) return v.slice(0, 4).every(inRange) ? { arc, v, n } : null;
    const ok = inRange(v[0]) && inRange(v[1]) && v[2] >= 0 && v[2] <= MAX_MM && Math.abs(v[4]) <= 360 && v[4] !== 0;
    return ok ? { arc, v, n } : null;
}

function segmentPoints(segment) {
    const { arc, v, n } = readSegment(segment);
    return Array.from({ length: n }, (_, i) => {
        if (!arc) {
            const den = n > 1 ? n - 1 : 1;
            return [divRound(v[0] * den + (v[2] - v[0]) * i, den), divRound(v[1] * den + (v[3] - v[1]) * i, den)];
        }
        const den = Math.abs(v[4]) === 360 ? n : (n > 1 ? n - 1 : 1);
        const radians = (v[3] % 360 + v[4] * i / den) * Math.PI / 180;
        return [round(v[0] + v[2] * Math.cos(radians)), round(v[1] + v[2] * Math.sin(radians))];
    });
}

// LEDs per addressable pixel. Only the UI uses it (counts are pixels), so a bad value reads as 1.
const groupOf = ({ group }) => (Number.isInteger(group) && group >= 1 && group <= MAX_GROUP ? group : 1);
// Omits the default, so definitions without the member stay as they were.
function setOrOmit(target, key, value, fallback) {
    if (value === fallback) delete target[key];
    else target[key] = value;
}
// The strips' LED type, or 'Mixed'.
function typeOf(strips) {
    const types = new Set(strips.map((s) => s.type ?? TYPES[0]));
    return types.size > 1 ? 'Mixed' : [...types][0] ?? TYPES[0];
}
const setType = (strips, type) => strips.forEach((s) => setOrOmit(s, 'type', type, TYPES[0]));
// What a new strip takes from the others: their type, when they agree on one.
const sharedType = (strips) => {
    const type = typeOf(strips);
    return type === TYPES[0] || !TYPES.includes(type) ? {} : { type };
};

const ledCount = (strip) => strip.segs.reduce((sum, s) => sum + readSegment(s).n, 0);
const totalLeds = (definition) => definition.strips.reduce((sum, s) => sum + ledCount(s), 0);

// Per strip, [x, y] of every LED as the firmware computes it before recentring.
const expand = (definition) => definition.strips.map((s) => s.segs.flatMap(segmentPoints));

function bounds(strips) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const points of strips) {
        for (const [x, y] of points) {
            box[0] = Math.min(box[0], x);
            box[1] = Math.min(box[1], y);
            box[2] = Math.max(box[2], x);
            box[3] = Math.max(box[3], y);
        }
    }
    return box;
}

const tooWide = (definition) => {
    const [x0, y0, x1, y1] = bounds(expand(definition));
    return x1 - x0 > MAX_MM || y1 - y0 > MAX_MM;
};

// Whether the page and the designer can work on it at all (limits are validate()'s job).
function usable(definition) {
    if (!isObject(definition) || !Array.isArray(definition.strips)) return false;
    const strips = definition.strips;
    if (strips.length < 1 || strips.length > 8) return false;
    if (!strips.every((s) => isObject(s) && Array.isArray(s.segs) && s.segs.length && s.segs.every(readSegment))) return false;
    return totalLeds(definition) <= 10000;
}

// The first thing the lamp would refuse, as { message, strip } (strip 0-based, -1 for none), or null.
function validate(definition, board) {
    const fail = (message, strip = -1) =>
        ({ message: strip < 0 ? message : `Strip ${strip + 1}: ${message}`, strip });
    if (!usable(definition)) return fail('Not a lamp definition');
    if (definition.v !== 1) return fail('Unsupported definition version');
    if (depth(definition) > 10) return fail('Definition is nested too deeply');
    if (typeof definition.name !== 'string' || !/^[ -~]{1,24}$/.test(definition.name)) {
        return fail('Name must be 1-24 printable ASCII characters');
    }
    const mA = definition.mA;
    if (mA != null && !(Number.isInteger(mA) && mA >= 100 && mA <= 10000)) return fail('mA must be 100-10000');
    if (definition.volts != null && !VOLTS.includes(definition.volts)) return fail('volts must be 5 or 12');
    if (definition.layout !== 'surface' && definition.layout !== 'perimeter') {
        return fail('layout must be surface or perimeter');
    }
    if (definition.strips.length > board.maxStrips) return fail('Too many strips');
    let total = 0;
    for (const [i, strip] of definition.strips.entries()) {
        if (!board.pins.includes(strip.pin)) return fail('this board cannot drive that pin', i);
        if (definition.strips.slice(0, i).some((s) => s.pin === strip.pin)) return fail('pin is already in use', i);
        if (strip.order != null && !ORDERS.includes(strip.order)) return fail('unknown colour order', i);
        if (strip.type != null && !TYPES.includes(strip.type)) return fail('unknown LED type', i);
        if ((strip.type ?? TYPES[0]) !== (definition.strips[0].type ?? TYPES[0])) {
            return fail('LED type differs from strip 1', i);
        }
        total += ledCount(strip);
        if (total > board.maxLeds) return fail('too many LEDs for this board', i);
    }
    if (tooWide(definition)) return fail('Lamp is larger than 5000 mm');
    if (sizeOf(definition) > board.maxBytes) return fail(`Definition is larger than ${board.maxBytes} bytes`);
    const least = leastMa(definition);
    if ((mA ?? 500) < least) {
        return fail(`${total} ${groupOf(definition) > 1 ? 'pixels' : 'LEDs'} need at least ${least} mA`);
    }
    return null;
}

// A file or pasted text: { definition } or { error }. Limit errors are left for validate().
function parseImport(text, board) {
    let definition = null;
    let size = 0;
    try {
        if (text.length >= 1e6) return { error: `Larger than ${board.maxBytes} bytes` };
        definition = JSON.parse(text);
        size = sizeOf(definition);
    } catch (e) { definition = null; }  // not JSON, or nested too deeply to write back
    if (!isObject(definition)) return { error: 'Not a JSON file' };
    if (definition.v !== 1) return { error: 'Unsupported definition version' };
    if (size > board.maxBytes) return { error: `Larger than ${board.maxBytes} bytes` };
    if (!usable(definition)) return { error: 'Not a lamp definition' };
    if (definition.name == null) definition.name = 'Custom';
    return { definition };
}

// A strip nobody has arranged: flagged, and still the ring arrange() made.
function isAuto(strip) {
    const arc = strip.auto === true && strip.segs.length === 1 && strip.segs[0].arc;
    return !!arc && arc[0] === 0 && arc[1] === 0 && arc[3] === 90 && arc[4] === -360;
}

// Concentric rings for the unarranged strips, 20 mm apart where room allows. In place.
function arrange(definition) {
    const placed = [];
    for (const strip of definition.strips) {
        if (!isAuto(strip)) continue;
        const n = ledCount(strip);
        const pitch = PITCH_MM * groupOf(definition);
        const base = Math.min(MAX_MM / 2, Math.max(10, Math.round(n * pitch / (2 * Math.PI))));
        let radius = base;
        for (const other of [...placed].sort((a, b) => a - b)) {
            if (Math.abs(other - radius) < 20) radius = other + 20;
        }
        if (radius > MAX_MM / 2) radius = base;
        placed.push(radius);
        if (strip.segs[0].arc[2] !== radius) delete strip.designer;
        strip.segs = [{ arc: [0, 0, radius, 90, -360, n] }];
    }
    if (definition.strips.every(isAuto)) definition.layout = 'perimeter';
}

const freePins = (definition, index, pins) =>
    pins.filter((pin) => !definition.strips.some((s, i) => i !== index && s.pin === pin));

// Null when there is no pin, strip slot or LED left.
function addStrip(definition, board) {
    const next = copy(definition);
    const pin = freePins(next, -1, board.pins)[0];
    const n = Math.min(60, board.maxLeds - totalLeds(next));
    if (pin === undefined || next.strips.length >= board.maxStrips || n < 1) return null;
    next.strips.push({
        pin, order: 'GRB', ...sharedType(next.strips), auto: true, segs: [{ arc: [0, 0, 10, 90, -360, n] }],
    });
    arrange(next);
    return next;
}

const newDefinition = (board) =>
    addStrip({ v: 1, name: 'Custom', mA: 500, layout: 'perimeter', strips: [] }, board);

function removeStrip(definition, index) {
    const next = copy(definition);
    next.strips.splice(index, 1);
    arrange(next);
    return next;
}

// Gives the segment `count` LEDs at the spacing it has, keeping its start. `spacing` is for a
// segment that has none.
function stretch(segment, count, spacing) {
    const { arc, v, n } = readSegment(segment);
    const out = [...v];
    out[out.length - 1] = count;
    if (count > 1 && !arc) {
        let dx = v[2] - v[0];
        let dy = v[3] - v[1];
        const length = Math.hypot(dx, dy);
        const scale = n > 1 ? 1 / (n - 1) : (length ? spacing / length : 0);
        dx = n === 1 && !length ? spacing : dx * scale;
        dy *= scale;
        out[2] = round(v[0] + dx * (count - 1));
        out[3] = round(v[1] + dy * (count - 1));
    } else if (count > 1 && Math.abs(v[4]) < 360) {
        const step = n > 1 ? v[4] / (n - 1) : (v[2] ? Math.sign(v[4]) * spacing / v[2] * 180 / Math.PI : 0);
        const sweep = round(step * (count - 1)) || Math.sign(step);
        if (sweep && Math.abs(sweep) < 360) out[4] = sweep;
    }
    return arc ? { ...segment, arc: out } : { ...segment, line: out };
}

// Cuts or extends a strip at its end. A shape that would leave the limits only changes count.
function setCount(definition, index, count) {
    const next = copy(definition);
    const strip = next.strips[index];
    let total = ledCount(strip);
    if (total === count) return next;
    delete strip.designer;
    if (isAuto(strip)) {
        strip.segs[0].arc[5] = count;
        arrange(next);
        return next;
    }
    const segs = strip.segs;
    let last = readSegment(segs[segs.length - 1]).n;
    while (total - count >= last && segs.length > 1) {
        segs.pop();
        total -= last;
        last = readSegment(segs[segs.length - 1]).n;
    }
    if (total === count) return next;
    const end = segs.length - 1;
    const before = segs[end];
    const m = last + count - total;
    segs[end] = stretch(before, m, PITCH_MM * groupOf(next));
    if (!readSegment(segs[end]) || tooWide(next)) {
        const key = before.arc ? 'arc' : 'line';
        segs[end] = { ...before, [key]: [...before[key].slice(0, -1), m] };
    }
    return next;
}

// Arranges the unarranged rings again at the new pixel pitch; other shapes are left where they are.
function setGroup(definition, group) {
    const next = copy(definition);
    setOrOmit(next, 'group', group, 1);
    arrange(next);
    return next;
}

// The lamp runs above a supply limit below this (power-limits.h): dark pixels and the board draw too.
const leastMa = (definition) => Math.ceil(totalLeds(definition)
    * (definition.volts === 12 || typeOf(definition.strips) !== TYPES[0] ? 1.44 : 1.33)) + 60;

// Red, green, blue at full and dark, mW per pixel.
const pixelMw = (millivolts, type) => (millivolts === 12000 ? [222, 222, 222, 12]
    : type !== TYPES[0] ? [93, 93, 93, 5] : [80, 55, 75, 5]);

// A built-in model's brightness ceiling for a budget (power-limits.h, brightness-ceiling.h), as a percentage
// of full output; test/fixtures/brightness-cap-vectors.json pins the two. `level` is the white the
// ceiling is calibrated on, `type` the lamp's LED type.
function brightnessCap(mA, { leds, millivolts = 5000, level = 255, type = TYPES[0] }) {
    const [r, g, b, dark] = pixelMw(millivolts, type);
    const draw = (((level * r) >> 8) + ((level * g) >> 8) + ((level * b) >> 8) + dark) * leds;
    const budget = Math.floor(mA * millivolts / 1000);
    return draw ? Math.min(255, Math.max(1, Math.floor(budget * 255 / draw))) : 255;
}

const capPercent = (cap) => Math.max(1, Math.round(cap * 100 / 255));

// A custom lamp's cap: what FastLED's limiter allows full white (fullWhiteCeiling(), power-limits.h).
// `board` is GET /custom-model: the board's own draw and status pixel.
function lampCap(definition, { mcuMw, statusPixels }) {
    const millivolts = (definition.volts ?? 5) * 1000;
    const [r, g, b, dark] = pixelMw(millivolts, typeOf(definition.strips));
    let fixed = mcuMw + statusPixels * dark;
    let lit = 0;
    for (const strip of definition.strips) {
        const leds = ledCount(strip);
        fixed += leds * dark;
        lit += ((leds * 255 * r) >> 8) + ((leds * 255 * g) >> 8) + ((leds * 255 * b) >> 8);
    }
    const spare = Math.floor((definition.mA ?? 500) * millivolts / 1000) - fixed;
    return Math.max(1, Math.min(255, Math.floor(((spare + 1) * 256 - 1) / lit) - 1));
}

export {
    brightnessCap, capPercent, lampCap,
    COLORS, MAX_GROUP, ORDERS, PITCH_MM, TYPES, VOLTS, addStrip, arrange, bounds, expand, freePins, groupOf, isAuto,
    ledCount, leastMa, newDefinition, parseImport, readSegment, removeStrip, setCount, setGroup, setOrOmit,
    setType, sharedType, sizeOf, totalLeds, typeOf, usable, validate,
};
