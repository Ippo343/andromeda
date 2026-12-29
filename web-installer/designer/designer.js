// The designer's wiring (#1144). Embedded in the lamp's page it talks to it over postMessage
// (docs/subsystems/web-ui.md#designer-protocol); opened directly it keeps the drawing in this browser.

import {
    MAX_GROUP, ORDERS, VOLTS, groupOf, newDefinition, parseImport, setOrOmit, setType, sharedType, typeOf, usable,
} from './custom-lamp-logic.js';
import {
    BOARDS, COLORS, NAMES, change, countOf, describe, dim, drag, fieldsOf, fits, fromDefinition, handles, move,
    newShape, parseField, pick, points, problems, readBoard, regroup, reverse, shapesOf, shown, toDefinition,
    totalOf, unitOf,
} from './designer-logic.js';

const KEY = 'andromeda-designer';
const embedded = window.parent !== window;
const $ = (id) => document.getElementById(id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

let board = null;
let doc = null;
let sel = -1;           // index into doc.shapes
let strip = 0;          // the selected strip
let lit = 1;            // the slider's LED, 1-based
let lighting = false;   // whether the lamp should show it
let sent = null;        // the last highlight posted
let snap = true;
let view = { x: 0, y: 0, z: 1 };  // centre in screen-down mm, mm per pixel
let past = [];
let clean = '';         // the drawing as the lamp has it
let busy = false;
let note = '';          // the lamp's answer or an import problem
let loaded = { pins: [], live: [] };  // the lamp's own strips, for highlight
let parentOrigin = '*';

const current = () => (doc && sel >= 0 ? doc.shapes[sel] : null);
const group = () => groupOf(doc.extra);
const one = () => (group() > 1 ? 'pixel' : 'LED');
const extras = () => doc.strips.map((s) => s.extra);
// With every strip deleted, what is left of the last one's type.
const typed = () => (doc.strips.length ? extras() : [doc.spare ||= {}]);

function post(message) {
    window.parent.postMessage({ andromeda: 1, ...message }, parentOrigin);
}

// --- history ----------------------------------------------------------------

const snapshot = () => JSON.stringify(doc);

function record(before) {
    if (before === snapshot()) return;
    past.push(before);
    if (past.length > 100) past.shift();
    note = '';
}

// iOS keeps a field focused when a button is tapped: end its edit first, so that its pending
// snapshot cannot undo what the button does.
function leaveField({ target }) {
    const field = document.activeElement;
    if (field.matches('input') && !target.closest('label')?.contains(field)) field.blur();
}

function edit(apply) {
    if (busy) return;  // what the lamp is saving is already on its way
    const before = snapshot();
    apply();
    record(before);
    render();
}

// A shape somebody touched is no longer a ring the lamp's page may rearrange.
function touch(s) {
    delete doc.strips[s].extra.auto;
}

function clampSelection() {
    strip = clamp(strip, 0, Math.max(0, doc.strips.length - 1));
    if (!current()) sel = -1;
}

function undo() {
    if (busy || gesture) return;
    if (!past.length) return;
    doc = JSON.parse(past.pop());
    sel = -1;
    note = '';
    clampSelection();
    render();
}

function selectStrip(s) {
    if (s !== strip) lit = 1;
    strip = s;
}

function selectShape(index) {
    sel = index;
    if (current()) selectStrip(current().s);
}

// --- the canvas -------------------------------------------------------------

const size = () => {
    const rect = $('canvas').getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width || 800, height: rect.height || 600 };
};

// Client pixels to mm, y up.
function world(clientX, clientY) {
    const r = size();
    return [view.x + (clientX - r.left - r.width / 2) * view.z, -(view.y + (clientY - r.top - r.height / 2) * view.z)];
}

function zoom(factor, at) {
    const z = clamp(view.z * factor, 0.1, 20);
    const q = z / view.z;
    const [ax, ay] = at ? [at[0], -at[1]] : [view.x, view.y];
    view = { x: ax - (ax - view.x) * q, y: ay - (ay - view.y) * q, z };
    draw();
}

function fit(closest = 0.1) {
    const all = doc.shapes.flatMap(points);
    view = { x: 0, y: 0, z: 1 };
    if (all.length) {
        const xs = all.map((p) => p[0]);
        const ys = all.map((p) => p[1]);
        const [a, b, c, d] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const r = size();
        // Room around the lamp for the handles and, on a narrow screen, the buttons over the canvas.
        view = {
            x: (a + b) / 2, y: -(c + d) / 2,
            z: clamp(Math.max((b - a + 120) / r.width, (d - c + 120) / r.height,
                (b - a) / (r.width - 110), (d - c) / (r.height - 160)), closest, 20),
        };
    }
    draw();
}

const f = (v) => v.toFixed(1);
const at = ([x, y]) => `${f(x)} ${f(-y)}`;
const dots = (list) => list.map((p) => `M${at(p)}h0.01`).join('');

function set(id, attributes) {
    for (const [key, value] of Object.entries(attributes)) $(id).setAttribute(key, value);
}

function draw() {
    if (!doc) return;
    const { width, height } = size();
    const { x, y, z } = view;
    const [vw, vh] = [width * z, height * z];
    set('canvas', { viewBox: `${x - vw / 2} ${y - vh / 2} ${vw} ${vh}` });

    const step = z > 5 ? 500 : z > 2 ? 200 : z > 0.4 ? 50 : 10;
    const x0 = Math.floor((x - vw / 2) / step) * step;
    const y0 = Math.floor((y - vh / 2) / step) * step;
    let grid = '';
    for (let gx = x0; gx <= x + vw / 2; gx += step) grid += `M${gx} ${y0}v${vh + step}`;
    for (let gy = y0; gy <= y + vh / 2; gy += step) grid += `M${x0} ${gy}h${vw + step}`;
    set('grid', { d: grid, 'stroke-width': z });
    set('axes', { d: `M-20000 0H20000M0 -20000V20000`, 'stroke-width': z });

    const outlines = doc.shapes.map(points);
    const per = doc.strips.map((_, s) => outlines.filter((__, i) => doc.shapes[i].s === s).flat());
    const path = (d, color, more) => {
        const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        el.setAttribute('d', d);
        el.setAttribute('stroke', color);
        for (const [key, value] of Object.entries(more)) el.setAttribute(key, value);
        return el;
    };
    $('leds').replaceChildren(...per.flatMap((list, s) => {
        if (!list.length) return [];
        const color = COLORS[doc.strips[s].color];
        return [
            path(`M${list.map(at).join('L')}`, color, { 'stroke-opacity': 0.35, 'stroke-width': Math.max(2, z) }),
            path(dots(list), color, { class: 'strip-leds', 'stroke-width': Math.max(7, 5 * z), 'stroke-linecap': 'round' }),
        ];
    }));
    const ring = Math.max(10, 6 * z);
    set('starts', {
        d: per.filter((l) => l.length).map(([[sx, sy]]) =>
            `M${f(sx - ring)} ${f(-sy)}a${ring} ${ring} 0 1 0 ${2 * ring} 0a${ring} ${ring} 0 1 0 ${-2 * ring} 0`).join(''),
        'stroke-width': Math.max(2, z),
    });

    let box = '';
    let grips = '';
    let glyphs = '';
    const o = current();
    if (o) {
        const { w, h } = dim(o);
        const hw = w / 2 + 14;
        const hh = h / 2 + 14;
        const c = Math.cos(o.r * Math.PI / 180);
        const s = Math.sin(o.r * Math.PI / 180);
        const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]
            .map(([px, py]) => [o.x + px * c - py * s, o.y + px * s + py * c]);
        box = `M${corners.map(at).join('L')}Z`;
        const h2 = handles(o, z);
        grips = dots([h2.size, h2.turn]);
        const [a, t] = [h2.size, h2.turn].map(([px, py]) => [px, -py]);
        const u = 5 * z;
        const fx = (a[0] - o.x) * (a[1] + o.y) < 0 ? -1 : 1;
        glyphs = `M${f(a[0] - fx * u)} ${f(a[1] - u)}l${2 * fx * u} ${2 * u}m${-fx * u} 0h${fx * u}v${-u}`
            + `M${f(a[0] - fx * u)} ${f(a[1])}v${-u}h${fx * u}`
            + `M${f(t[0] + u)} ${f(t[1])}a${u} ${u} 0 1 1 ${-u} ${-u}h${u}m${-0.6 * u} ${-0.6 * u}`
            + `l${0.6 * u} ${0.6 * u}l${-0.6 * u} ${0.6 * u}`;
    }
    set('box', { d: box, 'stroke-width': z, 'stroke-dasharray': `${5 * z} ${4 * z}` });
    set('handles', { d: grips, 'stroke-width': 24 * z });
    set('glyphs', { d: glyphs, 'stroke-width': 2 * z });

    const list = per[strip] || [];
    const marker = list.length ? dots([list[Math.min(lit, list.length) - 1]]) : '';
    set('halo', { d: marker, 'stroke-width': Math.max(30, 18 * z) });
    set('marker', { d: marker, 'stroke-width': Math.max(11, 7 * z) });

    const all = per.flat();
    const span = (i) => Math.round(Math.max(...all.map((p) => p[i])) - Math.min(...all.map((p) => p[i])));
    $('size').textContent = all.length ? `${span(0)} × ${span(1)} mm` : 'Empty';
    $('zoompct').textContent = `${Math.round(100 / z)}%`;
}

// --- panels -----------------------------------------------------------------

// Keeps `list` at `count` copies of a template. Rows are reused, so a focused control or a pointer
// drag survives a render.
function fill(list, template, count) {
    while (list.children.length > count) list.lastElementChild.remove();
    while (list.children.length < count) {
        list.appendChild($(template).content.firstElementChild.cloneNode(true));
    }
    return [...list.children];
}

function options(select, values) {
    if (same([...select.options].map((o) => o.value), values.map(String))) return;
    select.replaceChildren(...values.map((value) => {
        const el = document.createElement('option');
        el.value = el.textContent = value;
        return el;
    }));
}

const put = (input, value) => {
    if (document.activeElement === input) return;
    input.value = value;
    input.removeAttribute('aria-invalid');
};

const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };

function renderStrips(found) {
    fill($('strips'), 'stripRow', doc.strips.length).forEach((row, i) => {
        const { pin, order, color } = doc.strips[i];
        row.dataset.index = i;
        row.style.setProperty('--c', COLORS[color]);
        row.classList.toggle('on', i === strip);
        const button = row.querySelector('.pick');
        button.setAttribute('aria-label', `Select strip on pin ${pin}`);
        button.setAttribute('aria-pressed', String(i === strip));
        const pins = row.querySelector('[data-act="pin"]');
        options(pins, board.pins.includes(pin) ? board.pins : [pin, ...board.pins]);
        pins.value = pin;
        const orders = row.querySelector('[data-act="order"]');
        options(orders, ORDERS.includes(order) ? ORDERS : [order, ...ORDERS]);
        orders.value = order;
        text(row.querySelector('.n'), String(countOf(doc, i)));
        text(row.querySelector('.unit'), unitOf(group()));
        row.querySelector('.count').title = `${group() > 1 ? 'Pixels' : 'LEDs'} on this strip`;
        row.querySelector('.remove').setAttribute('aria-label', `Delete strip on pin ${pin}`);
        text(row.querySelector('.error'), found.filter((p) => p.strip === i).map((p) => p.message).join(' '));
    });
    fill($('dots'), 'dotRow', doc.strips.length).forEach((button, i) => {
        const { pin, color } = doc.strips[i];
        button.dataset.index = i;
        button.style.setProperty('--c', COLORS[color]);
        button.setAttribute('aria-label', `Strip on pin ${pin}`);
        button.title = `Strip on pin ${pin}`;
        button.setAttribute('aria-pressed', String(i === strip));
    });
    const full = doc.strips.length >= board.maxStrips || !board.pins.some((p) => !doc.strips.some((s) => s.pin === p));
    $('addStrip').disabled = full;
}

const wired = () => doc.shapes.map((o, i) => i).filter((i) => doc.shapes[i].s === strip);

function renderWiring() {
    let from = 0;
    const list = wired();
    fill($('wiring'), 'wireRow', list.length).forEach((row, pos) => {
        const o = doc.shapes[list[pos]];
        const n = dim(o).n;
        const range = n === 1 ? `${from + 1}` : `${from + 1}–${from + n}`;
        row.dataset.pos = pos;
        row.style.setProperty('--c', COLORS[doc.strips[strip].color]);
        row.classList.toggle('on', list[pos] === sel);
        row.querySelector('.grip').setAttribute('aria-label',
            `Move ${NAMES[o.k]}, ${unitOf(group())} ${from + 1} to ${from + n}`);
        const button = row.querySelector('.pick');
        button.setAttribute('aria-pressed', String(list[pos] === sel));
        button.setAttribute('aria-label', `${NAMES[o.k]}, ${unitOf(group())} ${range}`);
        const kind = row.querySelector('.kind');
        if (kind.dataset.k !== o.k) {
            kind.dataset.k = o.k;
            kind.replaceChildren($(`add-${o.k}`).querySelector('svg').cloneNode(true));
        }
        text(row.querySelector('.name'), NAMES[o.k]);
        text(row.querySelector('.ledword'), `${group() > 1 ? 'Pixel' : 'LED'} `);
        text(row.querySelector('.nums'), range);
        from += n;
    });
}

function renderShape() {
    const o = current();
    text($('kind'), o ? NAMES[o.k] : 'No shape');
    text($('pitch'), o ? describe(o, group()) : 'Pick a shape, or add one.');
    for (const id of ['reverse', 'duplicate', 'delete']) $(id).disabled = !o;
    const fields = o ? fieldsOf(o, group()) : [];
    fill($('fields'), 'fieldRow', fields.length).forEach((row, i) => {
        const [key, label] = fields[i];
        const input = row.querySelector('input');
        input.dataset.key = key;
        input.inputMode = key === 'd' ? 'decimal' : 'numeric';
        text(row.querySelector('span'), label);
        put(input, shown(o, key, group()));
    });
}

// The slider only marks the drawing until the lamp's page can light the same LED.
function light() {
    const count = doc.strips.length ? countOf(doc, strip) : 0;
    lit = clamp(lit, 1, Math.max(1, count));
    $('lit').max = Math.max(1, count);
    $('lit').value = lit;
    text($('litText'), count ? `${group() > 1 ? 'Pixel' : 'LED'} ${lit} of ${count}` : `No ${unitOf(group())}`);
    const index = count ? loaded.pins.indexOf(doc.strips[strip].pin) : -1;
    const known = loaded.live.includes(index);
    $('bulb').disabled = embedded && !known;
    $('bulb').title = embedded ? (known ? `Light one ${one()} on the lamp` : 'Save first to light this strip')
        : `Marks one ${one()}`;
    for (const id of ['bulb', 'lit']) $(id).setAttribute('aria-label', `Light one ${one()} on the lamp`);
    $('bulb').setAttribute('aria-pressed', String(lighting && (known || !embedded)));
    if (!embedded) return;
    const next = lighting && known && !busy ? { strip: index, first: lit - 1, count: 1 } : null;
    if (same(next, sent)) return;
    sent = next;
    post({ type: 'highlight', ...(next || { off: true }) });
}

function choices(select, values, value, label) {
    options(select, values.includes(value) ? values : [...values, value]);
    for (const el of select.options) text(el, label(el.value));
    select.value = value;
}

const TYPE_LABELS = { 'WS2811-400': 'WS2811 400 kHz' };

// The whole lamp's type, voltage and grouping; a lamp that sends no types has none of them.
function renderLamp() {
    $('lampType').hidden = !board.types;
    if (!board.types) return;
    choices($('type'), board.types, typeOf(typed()), (v) => TYPE_LABELS[v] || v);
    choices($('volts'), VOLTS, doc.extra.volts ?? 5, (v) => `${v} V`);
    put($('group'), group());
}

function render() {
    if (!doc) return;
    clampSelection();
    const found = problems(doc, board);
    const total = totalOf(doc);
    for (const id of ['total', 'total2']) {
        text($(id), `${total} of ${board.maxLeds} ${unitOf(group())}`);
        $(id).classList.toggle('over', total > board.maxLeds);
    }
    put($('name'), doc.name);
    put($('mA'), doc.mA);
    $('undo').disabled = !past.length || busy;
    $('import').disabled = busy;
    for (const el of [document.querySelector('main'), document.querySelector('aside'), $('name')]) {
        el.toggleAttribute('inert', busy);
    }
    $('save').disabled = busy || !!found.length;
    $('export').disabled = !doc.shapes.length;
    for (const id of ['add-line', 'add-arc', 'add-rect', 'add-matrix']) $(id).disabled = !doc.strips.length;
    const bytes = !found.length && !toDefinition(doc, board.maxBytes).hinted;
    text($('message'), note || (found.length ? found[0].message : '')
        || (bytes ? 'Too big to keep the shapes: it will reopen as single runs and arcs.' : ''));
    renderStrips(found);
    renderWiring();
    renderShape();
    renderLamp();
    light();
    draw();
    if (!embedded) {
        try { localStorage.setItem(KEY, JSON.stringify({ board: board.name, doc })); } catch (e) { /* private mode */ }
    }
}

// --- fields -----------------------------------------------------------------

// A field may be emptied while typing; each value applies to the drawing as it was on focus, and
// leaving the field blank or invalid restores it. `apply` changes `doc`, or returns false.
function bind(container, apply, show) {
    let before = null;
    let valid = true;
    container.addEventListener('focusin', () => { before = snapshot(); valid = true; });
    container.addEventListener('input', (event) => {
        if (before === null) before = snapshot();
        const now = snapshot();
        doc = JSON.parse(before);
        valid = apply(event.target);
        if (!valid) doc = JSON.parse(now);
        event.target.setAttribute('aria-invalid', String(!valid));
        render();
    });
    container.addEventListener('focusout', (event) => {
        if (before === null) return;
        if (!valid) {
            doc = JSON.parse(before);
            note = '';  // what was wrong with it went with it
        }
        record(before);
        before = null;
        event.target.removeAttribute('aria-invalid');
        if (show) event.target.value = show(event.target);
        render();
    });
}

function applyShape(input) {
    const o = current();
    const value = o && parseField(input.dataset.key, input.value);
    if (value === null) return false;
    if (value === shown(o, input.dataset.key, group())) return true;
    const next = change(o, input.dataset.key, value, group());
    if (!fits(next)) return false;
    doc.shapes[sel] = next;
    touch(o.s);
    return true;
}

function applyName(input) {
    if (!/^[ -~]{1,24}$/.test(input.value)) return false;
    doc.name = input.value;
    return true;
}

function applyGroup(input) {
    const value = /^\d+$/.test(input.value) ? Number(input.value) : 0;
    if (value < 1 || value > MAX_GROUP) return false;
    const next = regroup(doc, value);
    note = next ? '' : `Too large at ${value} LEDs per pixel`;
    if (!next) return false;
    const resized = next !== doc;
    doc = next;
    if (resized) fit(1);
    return true;
}

function applySupply(input) {
    const value = /^\d+$/.test(input.value) ? Number(input.value) : 0;
    if (value < 100 || value > 10000) return false;
    doc.mA = value;
    return true;
}

// --- actions ----------------------------------------------------------------

function addShape(k, copy) {
    if (!doc.strips.length) return;
    edit(() => {
        const like = current() || shapesOf(doc, strip)[0];
        const made = copy || newShape(k, strip, [view.x, -view.y], like, group());
        if (!fits(made)) return;
        doc.shapes.push(made);
        sel = doc.shapes.length - 1;
        selectStrip(made.s);
        lit = 1;
        touch(made.s);
    });
}

function deleteShape() {
    if (!current()) return;
    edit(() => {
        touch(current().s);
        doc.shapes.splice(sel, 1);
        sel = -1;
    });
}

// Moves the shape at place `from` of the selected strip's wiring to place `to`.
function reorder(from, to) {
    const list = wired();
    to = clamp(to, 0, list.length - 1);
    if (from === to) return;
    const order = list.map((i) => doc.shapes[i]);
    order.splice(to, 0, ...order.splice(from, 1));
    list.forEach((i, pos) => { doc.shapes[i] = order[pos]; });
    sel = list[to];
    touch(strip);
}

function addStrip() {
    const pin = board.pins.find((p) => !doc.strips.some((s) => s.pin === p));
    if (pin === undefined || doc.strips.length >= board.maxStrips) return;
    edit(() => {
        const color = COLORS.findIndex((_, c) => !doc.strips.some((s) => s.color === c));
        doc.strips.push({ pin, order: 'GRB', color: Math.max(0, color), extra: sharedType(typed()) });
        sel = -1;
        selectStrip(doc.strips.length - 1);
    });
}

function removeStrip(index) {
    edit(() => {
        if (doc.strips.length === 1) doc.spare = { ...sharedType(extras()) };
        doc.strips.splice(index, 1);
        doc.shapes = doc.shapes.filter((o) => o.s !== index).map((o) => (o.s > index ? { ...o, s: o.s - 1 } : o));
        if (strip >= index) strip = Math.max(0, strip - 1);
        sel = -1;
        lit = 1;
    });
}

function setStrip(index, key, value) {
    edit(() => {
        const mine = doc.strips[index];
        // A pin in use changes places with this one.
        if (key === 'pin') for (const other of doc.strips) if (other.pin === value) other.pin = mine.pin;
        mine[key] = value;
    });
}

function pickStrip(index) {
    selectStrip(index);
    sel = doc.shapes.findIndex((o) => o.s === index);
    lit = 1;
    render();
}

function importText(value) {
    if (!board || busy) return;
    const result = parseImport(value, board);
    if (result.error) {
        note = result.error;
        render();
        return;
    }
    edit(() => {
        doc = fromDefinition(result.definition);
        sel = -1;
        strip = 0;
        lit = 1;
    });
    fit();
}

function exportFile() {
    const { definition } = toDefinition(doc, board.maxBytes);
    definition.strips = definition.strips.filter((s) => s.segs.length);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(definition)], { type: 'application/json' }));
    link.download = `${doc.name.replace(/[^\w.-]+/g, '-') || 'lamp'}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function save() {
    if (busy || problems(doc, board).length) return;
    busy = true;
    note = 'Saving…';
    render();
    post({ type: 'save', definition: toDefinition(doc, board.maxBytes).definition });
}

// --- canvas pointers --------------------------------------------------------

const pointers = new Map();
let gesture = null;

const middle = () => {
    const [a, b] = [...pointers.values()];
    return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, gap: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1 };
};

function down(event) {
    if (!doc || busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const canvas = $('canvas');
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.size === 2) {
        // The first finger may already have dragged something: put it back.
        if (gesture && gesture.before) doc = JSON.parse(gesture.before);
        const m = middle();
        gesture = { mode: 'pinch', z: view.z, gap: m.gap, anchor: world(m.x, m.y) };
        render();
        return;
    }
    if (pointers.size > 2) return;
    const from = world(event.clientX, event.clientY);
    const { mode, index } = pick(doc.shapes, sel, from, view.z);
    const start = [event.clientX, event.clientY];
    if (mode === 'pan') {
        gesture = { mode, start, view: { ...view } };
        return;
    }
    selectShape(index);
    gesture = { mode, index, from, start, moved: false, before: snapshot() };
    render();
}

function moveTo(event) {
    if (!pointers.has(event.pointerId) || !gesture) return;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (gesture.mode === 'pinch') {
        if (pointers.size < 2) return;
        const m = middle();
        const r = size();
        const z = clamp(gesture.z * gesture.gap / m.gap, 0.1, 20);
        view = {
            x: gesture.anchor[0] - (m.x - r.left - r.width / 2) * z,
            y: -gesture.anchor[1] - (m.y - r.top - r.height / 2) * z,
            z,
        };
        draw();
        return;
    }
    const dx = event.clientX - gesture.start[0];
    const dy = event.clientY - gesture.start[1];
    if (gesture.mode === 'pan') {
        view = { ...view, x: gesture.view.x - dx * view.z, y: gesture.view.y - dy * view.z };
        draw();
        return;
    }
    if (!gesture.moved && Math.hypot(dx, dy) < 3) return;
    gesture.moved = true;
    doc = JSON.parse(gesture.before);
    const o = doc.shapes[gesture.index];
    const next = drag(gesture.mode, o, gesture.from, world(event.clientX, event.clientY), snap);
    if (!same(next, o) && fits(next)) {
        doc.shapes[gesture.index] = next;
        touch(o.s);
    }
    render();
}

function up(event) {
    if (!pointers.delete(event.pointerId) || !gesture) return;
    if (gesture.before) record(gesture.before);
    gesture = null;
    render();
}

// --- wiring order drag ------------------------------------------------------

function grab(event) {
    const button = event.target.closest('button');
    if (!button || busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();  // ends a field's edit
    let pos = Number(button.closest('.wire').dataset.pos);
    const start = [event.clientX, event.clientY];
    const before = snapshot();
    const list = $('wiring');
    let moved = false;
    const moving = (e) => {
        if (e.pointerId !== event.pointerId) return;
        if (!moved && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 8) return;
        moved = true;
        const across = getComputedStyle(list).flexDirection === 'row';
        // The new place is the number of other rows that come before the pointer.
        const to = [...list.children].filter((row, i) => {
            if (i === pos) return false;
            const r = row.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            if (!across) return cy < e.clientY;
            return e.clientY > r.bottom || (e.clientY >= r.top && cx < e.clientX);
        }).length;
        sel = wired()[pos];
        reorder(pos, to);
        pos = clamp(to, 0, list.children.length - 1);
        render();
        [...list.children].forEach((row, i) => row.classList.toggle('moving', i === pos));
    };
    const drop = (e) => {
        if (e.pointerId !== event.pointerId) return;
        window.removeEventListener('pointermove', moving);
        window.removeEventListener('pointerup', drop);
        window.removeEventListener('pointercancel', drop);
        for (const row of list.children) row.classList.remove('moving');
        record(before);
        render();
    };
    window.addEventListener('pointermove', moving);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', drop);
}

function wiringKey(event) {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    const row = event.target.closest('.wire');
    if (!by || !row || busy) return;
    event.preventDefault();
    event.stopPropagation();
    const pos = Number(row.dataset.pos);
    const to = clamp(pos + by, 0, $('wiring').children.length - 1);
    const kind = event.target.classList.contains('grip') ? '.grip' : '.pick';
    edit(() => {
        sel = wired()[pos];
        reorder(pos, to);
    });
    $('wiring').children[to].querySelector(kind).focus();
}

function onKey(event) {
    if (!doc || busy || gesture || $('discard').open || event.target.closest('input, select, textarea')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
        return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || !current()) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        deleteShape();
        return;
    }
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (!by) return;
    event.preventDefault();
    const before = snapshot();
    const o = current();
    const step = snap ? 10 : 1;
    const next = move(o, o.x + by[0] * step, o.y + by[1] * step);
    if (!fits(next)) return;
    doc.shapes[sel] = next;
    touch(o.s);
    if (!event.repeat) record(before);  // a held key is one step
    render();
}

// --- the lamp's page --------------------------------------------------------

// Back, on screen or the phone's. 'stay' tells the page not to close us. An in-page question, not
// confirm(): browsers may suppress that in a cross-origin frame.
function leave() {
    const dialog = $('discard');
    if (dialog.open) closeQuestion();
    // While saving there is nothing to discard: the page finishes the save.
    else if (busy || !doc || snapshot() === clean) {
        post({ type: 'close' });
        return;
    } else if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    post({ type: 'stay' });
}

function closeQuestion() {
    const dialog = $('discard');
    if (dialog.close) dialog.close();
    else dialog.open = false;
}

function onMessage(event) {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || typeof message !== 'object' || message.andromeda !== 1) return;
    if (message.type === 'load') {
        const next = readBoard(message.board);
        if (!next || !Array.isArray(message.live)) return;
        parentOrigin = event.origin && event.origin !== 'null' ? event.origin : '*';
        board = next;
        const readable = usable(message.definition);
        const definition = readable ? message.definition : newDefinition(board);
        loaded = {
            pins: readable ? definition.strips.map((s) => s.pin) : [],
            live: message.live.filter((i) => Number.isInteger(i)),
        };
        start(fromDefinition(definition));
        if (!readable) {
            note = "The lamp's definition couldn't be read.";
            render();
        }
    } else if (message.type === 'back') {
        leave();
    } else if (message.type === 'result' && doc && busy) {
        busy = false;
        if (message.ok === true) {
            busy = true;  // the page closes the designer and restarts the lamp
            clean = snapshot();
            note = 'Saved. The lamp is restarting.';
        } else {
            note = typeof message.message === 'string' ? message.message.slice(0, 200) : "The lamp couldn't save it";
            if (Number.isInteger(message.strip) && doc.strips[message.strip]) selectStrip(message.strip);
        }
        render();
    }
}

// --- start ------------------------------------------------------------------

function start(next) {
    doc = next;
    clean = snapshot();
    past = [];
    sel = doc.shapes.length ? 0 : -1;
    strip = sel >= 0 ? doc.shapes[sel].s : 0;
    lit = 1;
    busy = false;
    note = '';
    document.body.removeAttribute('inert');
    $('connected').hidden = !embedded;
    text($('boardName'), board.label);
    render();
    fit(1);
    render();
}

function standalone() {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* nothing kept */ }
    $('boardLabel').hidden = false;
    $('board').replaceChildren(...Object.values(BOARDS).map((b) => {
        const el = document.createElement('option');
        el.value = b.name;
        el.textContent = b.label;
        return el;
    }));
    board = BOARDS[stored && stored.board] || BOARDS.esp32_c3_zero;
    $('board').value = board.name;
    $('board').addEventListener('change', () => {
        board = BOARDS[$('board').value];
        render();
    });
    try {
        toDefinition(stored.doc);
        start(stored.doc);
    } catch (e) {
        start(fromDefinition(newDefinition(board)));
    }
}

function init() {
    const on = (id, type, handler, opts) => $(id).addEventListener(type, handler, opts);
    for (const k of Object.keys(NAMES)) on(`add-${k}`, 'click', () => addShape(k));
    on('snap', 'click', () => {
        snap = !snap;
        $('snap').setAttribute('aria-pressed', String(snap));
    });
    on('zoomin', 'click', () => zoom(0.8));
    on('zoomout', 'click', () => zoom(1.25));
    on('fit', 'click', () => fit());
    on('canvas', 'wheel', (e) => {
        e.preventDefault();
        zoom(e.deltaY > 0 ? 1.1 : 1 / 1.1, world(e.clientX, e.clientY));
    }, { passive: false });
    on('canvas', 'pointerdown', down);
    on('canvas', 'pointermove', moveTo);
    on('canvas', 'pointerup', up);
    on('canvas', 'pointercancel', up);
    document.addEventListener('click', leaveField, true);
    on('undo', 'click', undo);
    on('reverse', 'click', () => edit(() => {
        touch(current().s);
        doc.shapes[sel] = reverse(current());
    }));
    on('duplicate', 'click', () => {
        const o = current();
        addShape(o.k, move(o, o.x + 30, o.y - 30));
    });
    on('delete', 'click', deleteShape);
    on('addStrip', 'click', addStrip);
    on('strips', 'click', (e) => {
        const button = e.target.closest('button');
        if (!button) return;
        const index = Number(button.closest('.strip').dataset.index);
        if (button.dataset.act === 'remove') removeStrip(index);
        else pickStrip(index);
    });
    on('strips', 'change', (e) => {
        const index = Number(e.target.closest('.strip').dataset.index);
        const key = e.target.dataset.act;
        setStrip(index, key, key === 'pin' ? Number(e.target.value) : e.target.value);
    });
    on('dots', 'click', (e) => {
        const button = e.target.closest('button');
        if (button) pickStrip(Number(button.dataset.index));
    });
    on('wiring', 'pointerdown', grab);
    on('wiring', 'keydown', wiringKey);
    on('wiring', 'click', (e) => {
        const row = e.target.closest('.wire');
        if (!row) return;
        selectShape(wired()[Number(row.dataset.pos)]);
        render();
    });
    bind($('fields'), applyShape, (input) => (current() ? shown(current(), input.dataset.key, group()) : ''));
    bind($('name'), applyName, () => doc.name);
    bind($('mA'), applySupply, () => doc.mA);
    bind($('group'), applyGroup, group);
    on('type', 'change', () => edit(() => setType(typed(), $('type').value)));
    on('volts', 'change', () => edit(() => setOrOmit(doc.extra, 'volts', Number($('volts').value), 5)));
    on('lit', 'input', () => {
        lit = Number($('lit').value);
        lighting = true;
        sent = null;  // the lamp may have ended the last one on its own
        light();
        draw();
    });
    on('bulb', 'click', () => {
        lighting = !lighting;
        light();
    });
    // The lamp's page drops the highlight when hidden.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'hidden' || !lighting) return;
        lighting = false;
        light();
    });
    on('import', 'click', () => $('file').click());
    on('file', 'change', () => {
        const file = $('file').files[0];
        $('file').value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => importText(String(reader.result));
        reader.readAsText(file);
    });
    on('export', 'click', exportFile);
    on('save', 'click', save);
    on('back', 'click', leave);
    on('keep', 'click', closeQuestion);
    on('drop', 'click', () => {
        closeQuestion();
        post({ type: 'close' });
    });
    document.addEventListener('paste', (e) => {
        if (e.target.closest && e.target.closest('input, textarea')) return;
        const value = e.clipboardData && e.clipboardData.getData('text');
        if (!value || !value.trim().startsWith('{')) return;
        e.preventDefault();
        importText(value);
    });
    document.addEventListener('keydown', onKey);
    if (window.ResizeObserver) new ResizeObserver(draw).observe($('canvas'));

    if (!embedded) {
        standalone();
        return;
    }
    $('back').hidden = false;
    $('save').hidden = false;
    document.body.setAttribute('inert', '');
    text($('message'), 'Waiting for the lamp…');
    window.addEventListener('message', onMessage);
    post({ type: 'ready' });
}

init();
