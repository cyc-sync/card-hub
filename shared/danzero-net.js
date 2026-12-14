/* DanZero Q-network forward pass (MLP 567 -> 512x5 -> 1, tanh).

   Shared between the browser (as globalThis.DanzeroNet) and Node tests.
   Weights come from `shared/danzero-weights.js` (fp16 base64) or from a raw
   fp32 blob, both produced by tools/danzero/export_weights.py.

   Layout of a layer in the blob: W ([in, out], row-major) then b ([out]).
   The activation is tanh on every hidden layer and linear on the output.

   The first layer is split: the state part of the observation (first 513
   dims) is shared by every candidate action, so `h0 = state513 * W0[0:513]`
   is computed once and each action only adds its own sparse contribution
   from the last 54 rows (`a * W0[513:567]`).
*/
((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DanzeroNet = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const STATE_DIM = 513;   // 567 - 54
  const FULL_DIM = 567;

  // fp16 -> fp64 lookup (built lazily, 128 KB)
  let HALF_LUT = null;
  function halfToFloat(h) {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const f = h & 0x03ff;
    if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
    if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
    return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
  }
  function halfLut() {
    if (!HALF_LUT) {
      HALF_LUT = new Float64Array(65536);
      for (let i = 0; i < 65536; i++) HALF_LUT[i] = halfToFloat(i);
    }
    return HALF_LUT;
  }

  function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      const buf = Buffer.from(b64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const net = {
    version: null,
    layers: [],        // {in, out, W: Float64Array(in*out), b: Float64Array(out)}
    ready: false,

    /** Decode the weight blob. `obj` = {version, dtype:'f16'|'f32', layers, b64}. */
    loadWeights(obj) {
      if (!obj || !obj.layers || !obj.b64) throw new Error('danzero-net: bad weights object');
      const bytes = base64ToBytes(obj.b64);
      const f16 = obj.dtype !== 'f32';
      const width = f16 ? 2 : 4;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const lut = f16 ? halfLut() : null;
      let offset = 0;
      const read = () => {
        const v = f16 ? lut[view.getUint16(offset, true)] : view.getFloat32(offset, true);
        offset += width;
        return v;
      };
      const layers = [];
      for (const spec of obj.layers) {
        const size = spec.in * spec.out;
        const W = new Float64Array(size);
        for (let i = 0; i < size; i++) W[i] = read();
        const b = new Float64Array(spec.out);
        for (let i = 0; i < spec.out; i++) b[i] = read();
        layers.push({ in: spec.in, out: spec.out, W, b });
      }
      if (offset !== bytes.byteLength) {
        throw new Error('danzero-net: weight blob size mismatch '
          + `(${offset} of ${bytes.byteLength} bytes)`);
      }
      this.version = obj.version || 'unknown';
      this.layers = layers;
      this.ready = true;
      this._scrap = null;
      return this;
    },

    isReady() {
      return this.ready;
    },

    /**
     * Q value of every candidate action.
     *
     * @param {Int8Array|number[]} state513 the 513-dim state block
     * @param {Array<Int8Array|number[]>} actions the 54-dim action blocks
     * @returns {Float64Array} one Q value per action
     */
    scoreActions(state513, actions) {
      if (!this.ready) throw new Error('danzero-net: weights not loaded');
      const L = this.layers;
      const n = actions.length;
      const q = new Float64Array(n);
      if (n === 0) return q;

      const h0 = this._h0 || (this._h0 = new Float64Array(L[0].out));
      if (state513.length !== STATE_DIM) {
        throw new Error(`danzero-net: state must be ${STATE_DIM} dims, got ${state513.length}`);
      }

      // ---- layer 0, state part (shared) ----
      const W0 = L[0].W, b0 = L[0].b, out0 = L[0].out;
      for (let j = 0; j < out0; j++) h0[j] = b0[j];
      for (let i = 0; i < STATE_DIM; i++) {
        const v = state513[i];
        if (v === 0) continue;
        const base = i * out0;
        for (let j = 0; j < out0; j++) h0[j] += v * W0[base + j];
      }
      const actBase = STATE_DIM * out0;

      // ---- layer 0, per-action part + tanh ----
      let cur = new Float64Array(n * out0);
      for (let k = 0; k < n; k++) {
        const a = actions[k];
        if (a.length !== FULL_DIM - STATE_DIM) {
          throw new Error(`danzero-net: action must be ${FULL_DIM - STATE_DIM} dims`);
        }
        const row = k * out0;
        for (let j = 0; j < out0; j++) cur[row + j] = h0[j];
        for (let t = 0; t < 54; t++) {
          const v = a[t];
          if (v === 0) continue;
          const base = actBase + t * out0;
          for (let j = 0; j < out0; j++) cur[row + j] += v * W0[base + j];
        }
        for (let j = 0; j < out0; j++) cur[row + j] = Math.tanh(cur[row + j]);
      }

      // ---- hidden layers (tanh) ----
      let width = out0;
      let next = null;
      for (let li = 1; li < L.length; li++) {
        const layer = L[li];
        const outW = layer.out;
        next = new Float64Array(n * outW);
        matmul(cur, n, width, layer.W, layer.b, outW, next);
        if (li < L.length - 1) {
          for (let i = 0, len = n * outW; i < len; i++) next[i] = Math.tanh(next[i]);
        }
        cur = next;
        width = outW;
      }

      for (let i = 0; i < n; i++) q[i] = cur[i];
      return q;
    },

    /** Warm up the JIT + LUT so the first real decision is not slow. */
    warmup() {
      if (!this.ready) return;
      const state = new Int8Array(STATE_DIM);
      const acts = [];
      for (let i = 0; i < 8; i++) {
        const a = new Int8Array(54);
        a[i] = 1;
        acts.push(a);
      }
      this.scoreActions(state, acts);
    }
  };

  /** C[m*out] = A[m*k] * B[k*out] + b[out], with B and C row-major. */
  function matmul(A, m, k, B, b, out, C) {
    const out4 = out - (out % 4);
    for (let i = 0; i < m; i++) {
      const aOff = i * k;
      const cOff = i * out;
      for (let j = 0; j < out; j++) C[cOff + j] = b[j];
      for (let kk = 0; kk < k; kk++) {
        const aik = A[aOff + kk];
        if (aik === 0) continue;
        const bOff = kk * out;
        let j = 0;
        for (; j < out4; j += 4) {
          C[cOff + j] += aik * B[bOff + j];
          C[cOff + j + 1] += aik * B[bOff + j + 1];
          C[cOff + j + 2] += aik * B[bOff + j + 2];
          C[cOff + j + 3] += aik * B[bOff + j + 3];
        }
        for (; j < out; j++) C[cOff + j] += aik * B[bOff + j];
      }
    }
  }

  net._matmul = matmul;
  net.STATE_DIM = STATE_DIM;
  net.FULL_DIM = FULL_DIM;
  return net;
});
