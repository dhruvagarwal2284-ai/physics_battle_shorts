// Deterministic transcendental functions.
//
// Different V8 builds (Node vs. Playwright's Chromium) return different
// last-bit results for Math.sin/cos/atan2/..., and a chaotic rigid-body
// simulation amplifies those differences into completely different battles.
// These fdlibm/musl ports use only + - * / and sqrt (all exactly specified by
// IEEE-754), so they give bit-identical results in every JS engine.
// install() swaps them into the global Math used by Matter.js and the engine.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PBS = root.PBS || {}).detmath = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PIO4 = 7.85398163397448278999e-01;
  const PIO2 = 1.57079632679489655800e+00;
  const PI = 3.14159265358979311600e+00;
  const PI_LO = 1.2246467991473531772e-16;

  // ---- sin / cos kernels (musl __sin.c / __cos.c) ----
  const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03, S3 = -1.98412698298579493134e-04,
    S4 = 2.75573137070700676789e-06, S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;
  const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03, C3 = 2.48015872894767294178e-05,
    C4 = -2.75573143513906633035e-07, C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;

  function ksin(x, y, iy) {
    const z = x * x, w = z * z;
    const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
    const v = z * x;
    if (iy === 0) return x + v * (S1 + z * r);
    return x - ((z * (0.5 * y - v * r) - y) - v * S1);
  }

  function kcos(x, y) {
    const z = x * x, w = z * z;
    const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
    const hz = 0.5 * z;
    const ww = 1.0 - hz;
    return ww + (((1.0 - ww) - hz) + (z * r - x * y));
  }

  // ---- argument reduction by pi/2 (Cody-Waite, three parts) ----
  const TOINT = 6755399441055744; // 1.5 / DBL_EPSILON
  const INVPIO2 = 6.36619772367581382433e-01;
  const P1 = 1.57079632673412561417e+00, P1T = 6.07710050650619224932e-11;
  const P2 = 6.07710050630396597660e-11, P2T = 2.02226624879595063154e-21;
  const P3 = 2.02226624871116645580e-21, P3T = 8.47842766036889956997e-32;
  const red = { n: 0, y0: 0, y1: 0 };

  function remPio2(x) {
    const fn = (x * INVPIO2 + TOINT) - TOINT;
    let r = x - fn * P1;
    let w = fn * P1T;
    // second and third iterations (always applied: deterministic, extra precision)
    let t = r;
    w = fn * P2;
    r = t - w;
    w = fn * P2T - ((t - r) - w);
    t = r;
    w = fn * P3;
    r = t - w;
    w = fn * P3T - ((t - r) - w);
    red.y0 = r - w;
    red.y1 = (r - red.y0) - w;
    red.n = fn | 0;
    return red;
  }

  const LIMIT = 1e6; // plenty for simulation angles; beyond this fall back to native

  function makeSin(nativeSin) {
    return function sin(x) {
      x = +x;
      const ax = x < 0 ? -x : x;
      if (!(ax < LIMIT)) return nativeSin(x); // NaN, Infinity, huge
      if (ax <= PIO4) return ax < 7.450580596923828e-9 ? x : ksin(x, 0, 0);
      const r = remPio2(x);
      switch (r.n & 3) {
        case 0: return ksin(r.y0, r.y1, 1);
        case 1: return kcos(r.y0, r.y1);
        case 2: return -ksin(r.y0, r.y1, 1);
        default: return -kcos(r.y0, r.y1);
      }
    };
  }

  function makeCos(nativeCos) {
    return function cos(x) {
      x = +x;
      const ax = x < 0 ? -x : x;
      if (!(ax < LIMIT)) return nativeCos(x);
      if (ax <= PIO4) return ax < 7.450580596923828e-9 ? 1.0 : kcos(x, 0);
      const r = remPio2(x);
      switch (r.n & 3) {
        case 0: return kcos(r.y0, r.y1);
        case 1: return -ksin(r.y0, r.y1, 1);
        case 2: return -kcos(r.y0, r.y1);
        default: return ksin(r.y0, r.y1, 1);
      }
    };
  }

  // ---- atan (fdlibm s_atan.c) ----
  const ATANHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
  const ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
  const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
    9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
    4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02];

  function atan(x) {
    x = +x;
    if (x !== x) return x;
    const neg = x < 0 || Object.is(x, -0);
    let ax = neg ? -x : x;
    if (ax >= 7.378697629483821e19) return neg ? -(ATANHI[3] + ATANLO[3]) : ATANHI[3] + ATANLO[3];
    let id;
    if (ax < 0.4375) {
      if (ax < 3.725290298461914e-9) return x;
      id = -1;
    } else if (ax < 1.1875) {
      if (ax < 0.6875) { id = 0; ax = (2.0 * ax - 1.0) / (2.0 + ax); } else { id = 1; ax = (ax - 1.0) / (ax + 1.0); }
    } else if (ax < 2.4375) {
      id = 2; ax = (ax - 1.5) / (1.0 + 1.5 * ax);
    } else {
      id = 3; ax = -1.0 / ax;
    }
    const z = ax * ax, w = z * z;
    const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    if (id < 0) { const r = ax - ax * (s1 + s2); return neg ? -r : r; }
    const r = ATANHI[id] - ((ax * (s1 + s2) - ATANLO[id]) - ax);
    return neg ? -r : r;
  }

  function makeAtan2(nativeAtan2) {
    return function atan2(y, x) {
      y = +y; x = +x;
      if (x !== x || y !== y) return NaN;
      if (!isFinite(x) || !isFinite(y)) return nativeAtan2(y, x); // exact constants, identical everywhere
      const yneg = y < 0 || Object.is(y, -0);
      if (y === 0) {
        if (x > 0 || Object.is(x, 0)) return y; // ±0
        return yneg ? -PI : PI;
      }
      if (x === 0) return yneg ? -PIO2 : PIO2;
      const z = atan(Math.abs(y / x));
      if (x > 0) return yneg ? -z : z;
      const r = PI - (z - PI_LO);
      return yneg ? -r : r;
    };
  }

  function makeAcos(atan2) {
    return function acos(x) {
      x = +x;
      if (!(x >= -1 && x <= 1)) return NaN;
      return atan2(Math.sqrt((1 - x) * (1 + x)), x);
    };
  }

  function makeAsin(atan2) {
    return function asin(x) {
      x = +x;
      if (!(x >= -1 && x <= 1)) return NaN;
      return atan2(x, Math.sqrt((1 - x) * (1 + x)));
    };
  }

  function install(M) {
    M = M || Math;
    if (M.__pbsDeterministic) return M;
    const native = { sin: M.sin, cos: M.cos, tan: M.tan, atan: M.atan, atan2: M.atan2, acos: M.acos, asin: M.asin };
    const sin = makeSin(native.sin), cos = makeCos(native.cos), atan2 = makeAtan2(native.atan2);
    M.sin = sin;
    M.cos = cos;
    M.tan = (x) => sin(x) / cos(x);
    M.atan = atan;
    M.atan2 = atan2;
    M.acos = makeAcos(atan2);
    M.asin = makeAsin(atan2);
    Object.defineProperty(M, '__pbsDeterministic', { value: native, enumerable: false });
    return M;
  }

  return { install };
});
