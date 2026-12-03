const fs = require('fs');
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const fail = (e) => { throw e; };
const keyOf = (c, r) => r * 32 + c;
const fin = (x) => Number.isFinite(x) ? x : fail('#NUM!');
const whole = (x) => Math.trunc(x);

const stripParens = (s) => {
  s = s.trim();
  while (s[0] === '(' && s[s.length - 1] === ')') {
    let d = 0, q = 0, ok = 1;
    for (let i = 0; i < s.length - 1; i++) {
      const ch = s[i];
      if (ch === '"') q ^= 1;
      else if (!q) {
        if (ch === '(') d++;
        else if (ch === ')' && --d === 0) { ok = 0; break; }
      }
    }
    if (!ok) break;
    s = s.slice(1, -1).trim();
  }
  return s;
};

const REF_RE = /^\$?([A-Z])\$?([1-9]\d{0,2})(?::\$?([A-Z])\$?([1-9]\d{0,2}))?$/;
const parseRect = (s) => {
  const m = REF_RE.exec(stripParens(s));
  if (!m) return null;
  const c1 = m[1].charCodeAt(0) - 64, r1 = +m[2];
  if (!m[3]) return [c1, r1, c1, r1, 0];
  const c2 = m[3].charCodeAt(0) - 64, r2 = +m[4];
  return [Math.min(c1, c2), Math.min(r1, r2), Math.max(c1, c2), Math.max(r1, r2), 1];
};

const splitArgs = (s) => {
  if (!s.trim()) return [];
  const out = [];
  let d = 0, q = 0, st = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') q ^= 1;
    else if (!q) {
      if (ch === '(') d++;
      else if (ch === ')') d--;
      else if (ch === ',' && d === 0) { out.push(s.slice(st, i)); st = i + 1; }
    }
  }
  out.push(s.slice(st));
  return out;
};

const NUM_RE = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%?)\s*$/;
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (v === null) return 0;
  if (typeof v === 'boolean') return +v;
  const m = NUM_RE.exec(v);
  if (!m) fail('#VALUE!');
  return m[2] ? +m[1] / 100 : +m[1];
};
const toText = (v) => {
  if (typeof v === 'string') return v;
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return v ? String(Number(v.toPrecision(15))) : '0';
};
const toBool = (v) => {
  if (typeof v === 'boolean') return v;
  if (v === null) return false;
  if (typeof v === 'number') return v !== 0;
  const u = v.toUpperCase();
  if (u === 'TRUE') return true;
  if (u === 'FALSE') return false;
  fail('#VALUE!');
};

const rank = (v) => typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2;
const order = (a, b) => {
  if (a === null && b === null) return 0;
  if (a === null) a = typeof b === 'number' ? 0 : typeof b === 'string' ? '' : false;
  else if (b === null) b = typeof a === 'number' ? 0 : typeof a === 'string' ? '' : false;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 1) {
    const la = a.toLowerCase(), lb = b.toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  }
  const x = +a, y = +b;
  return x < y ? -1 : x > y ? 1 : 0;
};

const evalWorkbook = (text) => {
  const cells = new Map();
  const formulas = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const t = line.indexOf('\t');
    const ref = line.slice(0, t);
    const c = ref.charCodeAt(0) - 64, r = +ref.slice(1);
    const k = keyOf(c, r);
    const raw = line.slice(t + 1);
    if (raw[0] === '=') {
      const f = { ref, c, r, k, src: raw.slice(1), f: 1, done: 0, val: 0, err: 0 };
      cells.set(k, f);
      formulas.push(f);
    } else {
      const val = raw[0] === "'" ? raw.slice(1)
        : raw === 'TRUE' ? true
        : raw === 'FALSE' ? false
        : /^-?\d+(\.\d+)?$/.test(raw) ? +raw : raw;
      cells.set(k, { f: 0, val });
    }
  }

  // Build static dependency graph over formula cells
  const deps = new Map();
  for (const f of formulas) {
    const clean = f.src.replace(/"(?:[^"]|"")*"/g, '""');
    const out = new Set();
    for (const m of clean.matchAll(/(?<![A-Za-z0-9_.])\$?([A-Z])\$?([1-9]\d{0,2})(?::\$?([A-Z])\$?([1-9]\d{0,2}))?(?![A-Za-z0-9_.(])/g)) {
      const c1 = m[1].charCodeAt(0) - 64, r1 = +m[2];
      if (!m[3]) {
        const g = cells.get(keyOf(c1, r1));
        if (g && g.f) out.add(g.k);
      } else {
        const c2 = m[3].charCodeAt(0) - 64, r2 = +m[4];
        const x1 = Math.min(c1, c2), x2 = Math.max(c1, c2);
        const y1 = Math.min(r1, r2), y2 = Math.max(r1, r2);
        for (const g of formulas) if (g.c >= x1 && g.c <= x2 && g.r >= y1 && g.r <= y2) out.add(g.k);
      }
    }
    deps.set(f.k, [...out]);
  }

  // Cycle detection: u is circular iff u reaches u in >= 1 steps
  const circ = new Set();
  for (const f of formulas) {
    const seen = new Set();
    const dfs = (u) => {
      for (const w of deps.get(u)) {
        if (w === f.k) return true;
        if (!seen.has(w)) { seen.add(w); if (dfs(w)) return true; }
      }
      return false;
    };
    if (dfs(f.k)) circ.add(f.k);
  }

  const getCell = (c, r) => {
    const x = cells.get(keyOf(c, r));
    if (!x) return null;
    if (!x.f) return x.val;
    if (circ.has(x.k)) fail('#CIRC!');
    if (!x.done) {
      try {
        const v = ev(x.src);
        x.val = v === null ? 0 : v;
      } catch (e) {
        x.err = e;
      }
      x.done = 1;
    }
    if (x.err) fail(x.err);
    return x.val;
  };

  const cellsOf = ([c1, r1, c2, r2]) => {
    const out = [];
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) out.push([c, r]);
    return out;
  };

  const numbers = (args) => {
    const out = [];
    for (const a of args) {
      const q = parseRect(a);
      if (q) {
        for (const [c, r] of cellsOf(q)) {
          const v = getCell(c, r);
          if (typeof v === 'number') out.push(v);
        }
      } else {
        out.push(toNum(ev(a)));
      }
    }
    return out;
  };

  const lookup = (v, coords, t) => {
    let found = -1;
    for (let k = 0; k < coords.length; k++) {
      let x;
      try { x = getCell(coords[k][0], coords[k][1]); } catch { continue; }
      if (x === null || typeof x !== typeof v) continue;
      const o = order(x, v);
      if (t === 0) { if (o === 0) return k; }
      else if (t === 1 ? o <= 0 : o >= 0) found = k;
      else break;
    }
    return found;
  };

  const chk = (a, lo, hi) => { if (a.length < lo || a.length > hi) fail('#VALUE!'); };
  const datePart = (a, idx) => {
    chk(a, 1, 1);
    const n = Math.floor(toNum(ev(a[0])));
    if (n < 61 || n > 2958465) fail('#NUM!');
    return +new Date((n - 25569) * 864e5).toISOString().split(/\D/)[idx];
  };
  const side = (a, left) => {
    chk(a, 1, 2);
    const t = toText(ev(a[0]));
    const n = a.length === 2 ? whole(toNum(ev(a[1]))) : 1;
    if (n < 0) fail('#VALUE!');
    return left ? t.slice(0, n) : n ? t.slice(-n) : '';
  };

  const FNS = {
    SUM: (a) => fin(numbers(a).reduce((s, x) => s + x, 0)),
    AVERAGE: (a) => {
      const xs = numbers(a);
      if (!xs.length) fail('#DIV/0!');
      return fin(xs.reduce((s, x) => s + x, 0) / xs.length);
    },
    MIN: (a) => {
      const xs = numbers(a);
      return xs.length ? xs.reduce((m, x) => x < m ? x : m) : 0;
    },
    MAX: (a) => {
      const xs = numbers(a);
      return xs.length ? xs.reduce((m, x) => x > m ? x : m) : 0;
    },
    COUNT: (a) => {
      let n = 0;
      for (const arg of a) {
        const q = parseRect(arg);
        if (q) {
          for (const [c, r] of cellsOf(q)) {
            try { if (typeof getCell(c, r) === 'number') n++; } catch {}
          }
        } else {
          try {
            const v = ev(arg);
            if (v !== null) { toNum(v); n++; }
          } catch {}
        }
      }
      return n;
    },
    IF: (a) => {
      chk(a, 2, 3);
      return toBool(ev(a[0])) ? ev(a[1]) : a.length === 3 ? ev(a[2]) : false;
    },
    VLOOKUP: (a) => {
      chk(a, 3, 4);
      const v = ev(a[0]);
      if (v === null) fail('#N/A');
      const q = parseRect(a[1]);
      if (!q) fail('#VALUE!');
      const col = whole(toNum(ev(a[2])));
      const approx = a.length === 4 ? toBool(ev(a[3])) : true;
      if (col < 1) fail('#VALUE!');
      if (col > q[2] - q[0] + 1) fail('#REF!');
      const k = lookup(v, cellsOf([q[0], q[1], q[0], q[3]]), approx ? 1 : 0);
      if (k < 0) fail('#N/A');
      return getCell(q[0] + col - 1, q[1] + k);
    },
    INDEX: (a) => {
      chk(a, 2, 3);
      const q = parseRect(a[0]);
      if (!q) fail('#VALUE!');
      let row = whole(toNum(ev(a[1]))), col = 1;
      if (a.length === 3) col = whole(toNum(ev(a[2])));
      else if (q[1] === q[3] && q[2] > q[0]) { col = row; row = 1; }
      if (row < 1 || col < 1) fail('#VALUE!');
      if (row > q[3] - q[1] + 1 || col > q[2] - q[0] + 1) fail('#REF!');
      return getCell(q[0] + col - 1, q[1] + row - 1);
    },
    MATCH: (a) => {
      chk(a, 2, 3);
      const v = ev(a[0]);
      if (v === null) fail('#N/A');
      const q = parseRect(a[1]);
      if (!q) fail('#VALUE!');
      const t = a.length === 3 ? Math.sign(whole(toNum(ev(a[2])))) : 1;
      if (q[1] !== q[3] && q[0] !== q[2]) fail('#N/A');
      const k = lookup(v, cellsOf(q), t);
      if (k < 0) fail('#N/A');
      return k + 1;
    },
    CONCAT: (a) => {
      let s = '';
      for (const arg of a) {
        const q = parseRect(arg);
        if (q) for (const [c, r] of cellsOf(q)) s += toText(getCell(c, r));
        else s += toText(ev(arg));
      }
      return s;
    },
    LEFT: (a) => side(a, 1),
    RIGHT: (a) => side(a, 0),
    LEN: (a) => { chk(a, 1, 1); return toText(ev(a[0])).length; },
    DATE: (a) => {
      chk(a, 3, 3);
      const y = whole(toNum(ev(a[0]))), m = whole(toNum(ev(a[1]))), d = whole(toNum(ev(a[2])));
      if (y < 1900 || y > 9999) fail('#NUM!');
      const s = Date.UTC(y, m - 1, d) / 864e5 + 25569;
      if (s < 61 || s > 2958465) fail('#NUM!');
      return s;
    },
    YEAR: (a) => datePart(a, 0),
    MONTH: (a) => datePart(a, 1),
    DAY: (a) => datePart(a, 2),
  };

  const ev = (raw) => {
    const s = stripParens(raw);
    let d = 0, q = 0, prev = '', bp = 9, bi = -1, bo = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q ^= 1; prev = '"'; continue; }
      if (q) continue;
      if (ch === ' ') continue;
      if (ch === '(') { d++; prev = '('; continue; }
      if (ch === ')') { d--; prev = ')'; continue; }
      if (d === 0) {
        const two = s.slice(i, i + 2);
        let op = '', pr = 9;
        if (two === '<>' || two === '<=' || two === '>=') { op = two; pr = 0; }
        else if (ch === '=' || ch === '<' || ch === '>') { op = ch; pr = 0; }
        else if (ch === '&') { op = ch; pr = 1; }
        else if (ch === '+' || ch === '-') {
          if (prev && !'([+-*/^&=<>'.includes(prev)) { op = ch; pr = 2; }
        }
        else if (ch === '*' || ch === '/') { op = ch; pr = 3; }
        else if (ch === '^') { op = ch; pr = 4; }
        if (op) {
          if (pr <= bp) { bp = pr; bi = i; bo = op; }
          if (op.length === 2) i++;
          prev = op[op.length - 1];
          continue;
        }
      }
      prev = ch;
    }
    if (bi >= 0) {
      const L = ev(s.slice(0, bi)), R = ev(s.slice(bi + bo.length));
      if (bo === '&') return toText(L) + toText(R);
      if (bp === 0) {
        const o = order(L, R);
        return bo === '=' ? o === 0 : bo === '<>' ? o !== 0 : bo === '<' ? o < 0 : bo === '>' ? o > 0 : bo === '<=' ? o <= 0 : o >= 0;
      }
      const x = toNum(L), y = toNum(R);
      if (bo === '+') return fin(x + y);
      if (bo === '-') return fin(x - y);
      if (bo === '*') return fin(x * y);
      if (bo === '/') return y === 0 ? fail('#DIV/0!') : fin(x / y);
      if (x === 0 && y === 0) fail('#NUM!');
      if (x === 0 && y < 0) fail('#DIV/0!');
      return fin(x ** y);
    }
    if (s[s.length - 1] === '%') return toNum(ev(s.slice(0, -1))) / 100;
    if (s[0] === '+') return ev(s.slice(1));
    if (s[0] === '-') { const x = toNum(ev(s.slice(1))); return x === 0 ? 0 : -x; }
    if (/^\d+(\.\d+)?$/.test(s)) return +s;
    if (s[0] === '"' && s[s.length - 1] === '"') return s.slice(1, -1).replaceAll('""', '"');
    const u = s.toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    const rc = parseRect(s);
    if (rc) return rc[4] ? fail('#VALUE!') : getCell(rc[0], rc[1]);
    const fm = /^([A-Za-z_][A-Za-z0-9_.]*)\s*\((.*)\)$/.exec(s);
    if (fm) {
      const fn = FNS[fm[1].toUpperCase()];
      if (!fn || !Object.hasOwn(FNS, fm[1].toUpperCase())) fail('#NAME?');
      return fn(splitArgs(fm[2]));
    }
    fail('#NAME?');
  };

  return formulas.map((f) => {
    let out;
    try {
      const v = getCell(f.c, f.r);
      out = typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE')
        : typeof v === 'string' ? JSON.stringify(v)
        : v === null ? '0' : String(v === 0 ? 0 : v);
    } catch (e) {
      out = e;
    }
    return `${f.ref}\t${out}\n`;
  }).join('');
};

for (const id of fs.readdirSync(IN).sort()) {
  const txt = fs.readFileSync(`${IN}/${id}/workbook.txt`, 'utf8');
  fs.mkdirSync(`${OUT}/${id}`, { recursive: true });
  fs.writeFileSync(`${OUT}/${id}/values.txt`, evalWorkbook(txt));
}
