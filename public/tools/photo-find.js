// 스캔에서 사진의 자리와 기울기를 찾는다. 화면이 없어도 돌아가는 계산만 두어 Node 테스트에서도 그대로 쓴다.
// 줄인 스캔에서 바탕색과 다른 덩어리를 찾고, 덩어리의 바깥 윤곽이 가장 곧게 모이는 각도로 네 변을 정한다.

/** 찾기에 쓰는 크기. 긴 변을 이만큼 줄이면 A4 에서 1px 이 약 0.2mm 다 */
export const FIND_SIDE = 1500;
const EDGE = 4; // 스캔 가장자리의 그림자 줄. 덩어리로 보지 않는다
const FRAME = 165; // 이보다 밝고 색이 없는 띠만 흰 테두리로 본다

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const quantile = (list, q) => {
  const s = Float32Array.from(list).sort();
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : 0;
};

/** 가장자리 띠에서 가장 흔한 밝기를 바탕으로 본다. 사진이 가장자리에 붙어 있어도 고른 색은 바탕뿐이다 */
function paper(data, w, h) {
  const band = Math.max(EDGE + 6, Math.round(Math.min(w, h) * 0.03));
  const at = [];
  const count = new Float64Array(256);
  for (let y = EDGE; y < h - EDGE; y++)
    for (let x = EDGE; x < w - EDGE; x++) {
      if (y >= band && y < h - band && x === band) x = w - band;
      const i = (y * w + x) * 4;
      const v = (data[i] + data[i + 1] * 2 + data[i + 2]) >> 2;
      count[v]++;
      at.push(i, v);
    }
  let best = 0;
  let mode = 255;
  for (let v = 0; v < 256; v++) {
    let n = 0;
    for (let k = -2; k <= 2; k++) n += count[v + k] ?? 0;
    if (n >= best) [best, mode] = [n, v];
  }
  const sum = [0, 0, 0];
  let n = 0;
  for (let k = 0; k < at.length; k += 2)
    if (Math.abs(at[k + 1] - mode) <= 5) {
      for (let c = 0; c < 3; c++) sum[c] += data[at[k] + c];
      n++;
    }
  // 가장자리에 고른 색이 드물면 여백 없이 사진만 있는 스캔이다
  return n > at.length * 0.12 ? sum.map((s) => s / n) : null;
}

/** 픽셀마다 바탕색과 얼마나 다른지. 잡티가 튀지 않게 3x3 평균으로 잰다 */
function difference(data, w, h, bg) {
  const d = new Float32Array(w * h);
  const row = new Float32Array(w);
  for (let c = 0; c < 3; c++)
    for (let y = 0; y < h; y++) {
      const [a, b] = [Math.max(0, y - 1) * w, Math.min(h - 1, y + 1) * w];
      for (let x = 0; x < w; x++) row[x] = data[(a + x) * 4 + c] + data[(y * w + x) * 4 + c] + data[(b + x) * 4 + c];
      for (let x = 0; x < w; x++) {
        const v = Math.abs((row[Math.max(0, x - 1)] + row[x] + row[Math.min(w - 1, x + 1)]) / 9 - bg[c]);
        if (v > d[y * w + x]) d[y * w + x] = v;
      }
    }
  return d;
}

/** 네모난 붓으로 넓히거나(value 1) 좁힌다(value 0). 바깥은 좁힐 때 채워진 것으로 본다 */
function brush(mask, w, h, r, value) {
  const pass = (src, n, m, step, jump) => {
    const out = new Uint8Array(src.length);
    for (let j = 0; j < m; j++) {
      let hits = 0;
      const at = (i) => (i >= 0 && i < n && src[j * jump + i * step] === value ? 1 : 0);
      for (let i = 0; i < r; i++) hits += at(i);
      for (let i = 0; i < n; i++) {
        hits += at(i + r) - at(i - r - 1);
        out[j * jump + i * step] = hits ? value : 1 - value;
      }
    }
    return out;
  };
  return pass(pass(mask, w, h, 1, w), h, w, w, 1);
}
const open = (mask, w, h, r) => brush(brush(mask, w, h, r, 0), w, h, r, 1);

/** 붙어 있는 픽셀끼리 묶는다. 너무 작은 것은 버린다 */
function blobs(mask, w, h, least) {
  const seen = new Uint8Array(mask.length);
  const stack = new Int32Array(mask.length);
  const out = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let top = 0;
    let n = 0;
    const cells = [];
    seen[start] = 1;
    stack[top++] = start;
    while (top) {
      const i = stack[--top];
      cells[n++] = i;
      const x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (j >= 0 && j < mask.length && mask[j] && !seen[j]) {
          seen[j] = 1;
          stack[top++] = j;
        }
    }
    if (n >= least) out.push(Int32Array.from(cells));
  }
  return out;
}

/** 덩어리를 가로와 세로로 훑어 네 방향에서 처음 만나는 윤곽점을 모은다 */
function outline(cells, d, w, h) {
  const [left, right] = [new Int32Array(h).fill(w), new Int32Array(h).fill(-1)];
  const [top, bottom] = [new Int32Array(w).fill(h), new Int32Array(w).fill(-1)];
  for (const i of cells) {
    const x = i % w;
    const y = (i - x) / w;
    if (x < left[y]) left[y] = x;
    if (x > right[y]) right[y] = x;
    if (y < top[x]) top[x] = y;
    if (y > bottom[x]) bottom[x] = y;
  }
  // 옅은 그림자가 아니라 사진이 시작되는 곳을 잡도록, 안쪽 진하기의 절반이 되는 지점을 소수점까지 구한다
  const edge = (i, step, room) => {
    const from = -Math.min(4, room);
    let peak = 0;
    for (let k = 0; k <= 6; k++) peak = Math.max(peak, d[i + k * step] ?? 0);
    const half = peak / 2;
    for (let k = from; k <= 6; k++) {
      const b = d[i + k * step] ?? 0;
      if (b < half) continue;
      if (k === from) return k;
      const a = d[i + (k - 1) * step];
      return k - (b - half) / Math.max(b - a, 1e-6);
    }
    return 0;
  };
  // 스캔 가장자리에서 잘린 곳은 사진의 변이 아니다
  const lim = EDGE + 2;
  const sides = { L: [], R: [], T: [], B: [] };
  const cut = { L: [], R: [], T: [], B: [] };
  const spans = [0, 0];
  for (let y = 0; y < h; y++) {
    if (right[y] < 0) continue;
    spans[0] += right[y] - left[y] + 1;
    (left[y] < lim ? cut : sides).L.push([left[y] < lim ? 0 : left[y] + edge(y * w + left[y], 1, left[y]), y + 0.5]);
    (right[y] >= w - lim ? cut : sides).R.push([right[y] >= w - lim ? w : right[y] + 1 - edge(y * w + right[y], -1, w - 1 - right[y]), y + 0.5]);
  }
  for (let x = 0; x < w; x++) {
    if (bottom[x] < 0) continue;
    spans[1] += bottom[x] - top[x] + 1;
    (top[x] < lim ? cut : sides).T.push([x + 0.5, top[x] < lim ? 0 : top[x] + edge(top[x] * w + x, w, top[x])]);
    (bottom[x] >= h - lim ? cut : sides).B.push([x + 0.5, bottom[x] >= h - lim ? h : bottom[x] + 1 - edge(bottom[x] * w + x, -w, h - 1 - bottom[x])]);
  }
  for (const k of "LRTB") if (sides[k].length < cut[k].length * 0.25) sides[k] = cut[k];
  return { sides, area: Math.min(...spans) };
}

/** 점들을 한 축에 놓았을 때 가장 많이 모인 정도와, 바깥에서 처음 만나는 뚜렷한 줄 */
function gather(points, cos, sin, outward, width) {
  const v = points.map(([x, y]) => (x * cos + y * sin) * outward);
  const lo = Math.min(...v);
  const step = width / 3;
  const bins = new Uint32Array(Math.ceil((Math.max(...v) - lo) / step) + 3);
  for (const p of v) bins[Math.floor((p - lo) / step) + 1]++;
  let most = 0;
  for (let i = 1; i < bins.length - 1; i++) most = Math.max(most, bins[i - 1] + bins[i] + bins[i + 1]);
  return { v, bins, lo, step, most };
}
function lineAt(points, cos, sin, outward) {
  const { v, bins, lo, step, most } = gather(points, cos, sin, outward, 2);
  const need = Math.max(most * 0.3, points.length * 0.1);
  for (let i = bins.length - 2; i > 0; i--)
    if (bins[i - 1] + bins[i] + bins[i + 1] >= need) {
      const c = lo + (i - 0.5) * step;
      return quantile(v.filter((p) => Math.abs(p - c) <= 1.5), 0.5) * outward;
    }
  return Math.max(...v) * outward;
}

/** 네모를 맞춘다. 각도는 -45~45도, 시계 방향이 + */
function fit(cells, d, w, h) {
  const { sides, area } = outline(cells, d, w, h);
  if (Object.values(sides).some((s) => s.length < 8)) return null;
  const score = (deg, width) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    return gather(sides.L, c, s, -1, width).most + gather(sides.R, c, s, 1, width).most + gather(sides.T, -s, c, -1, width).most + gather(sides.B, -s, c, 1, width).most;
  };
  let angle = 0;
  for (const [range, step, width] of [[45, 0.5, 5], [0.6, 0.1, 2.4], [0.12, 0.02, 1.2]]) {
    const mid = angle;
    let [best, sum, n] = [-1, 0, 0];
    for (let k = -Math.round(range / step); k <= Math.round(range / step); k++) {
      const at = score(mid + k * step, width);
      // 점수가 같은 구간에서는 가운데를 쓴다
      if (at > best) [best, sum, n] = [at, mid + k * step, 1];
      else if (at === best) [sum, n] = [sum + mid + k * step, n + 1];
    }
    angle = sum / n;
  }
  let box;
  for (let round = 0; ; round++) {
    const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    box = { angle, l: lineAt(sides.L, c, s, -1), r: lineAt(sides.R, c, s, 1), t: lineAt(sides.T, -s, c, -1), b: lineAt(sides.B, -s, c, 1), cells };
    if (round === 2) break;
    // 네 변에 붙은 점들로 최소제곱 직선을 구해 남은 기울기를 바로잡는다
    let [up, down] = [0, 0];
    for (const [points, across, at] of [[sides.L, true, box.l], [sides.R, true, box.r], [sides.T, false, box.t], [sides.B, false, box.b]]) {
      const on = points.map(([x, y]) => [x * c + y * s, y * c - x * s]).map(([u, v]) => (across ? [v, at - u] : [u, v - at])).filter((p) => Math.abs(p[1]) < 1.6);
      const [mx, my] = [0, 1].map((k) => on.reduce((n, p) => n + p[k], 0) / on.length);
      for (const [x, y] of on) [up, down] = [up + (x - mx) * (y - my), down + (x - mx) ** 2];
    }
    if (down) angle += (Math.atan(up / down) * 180) / Math.PI;
  }
  const size = (box.r - box.l) * (box.b - box.t);
  return box.r > box.l && box.b > box.t ? { ...box, fill: area / size } : null;
}
const neat = (b) => b && b.fill > 0.94 && b.fill < 1.05;

/** 모서리가 맞닿아 한 덩어리가 된 사진들을 떼어 본다. 모두 반듯한 네모가 될 때만 받아들인다 */
function split(box, d, w, h, least) {
  if (box.whole || neat(box)) return [box];
  const mask = new Uint8Array(w * h);
  for (const i of box.cells) mask[i] = 1;
  for (const part of [0.008, 0.016, 0.03]) {
    const seeds = blobs(brush(mask, w, h, Math.round(Math.max(w, h) * part), 0), w, h, least / 2);
    if (seeds.length < 2) continue;
    // 깎인 픽셀은 가장 가까운 조각에 돌려준다
    const owner = new Uint8Array(w * h);
    let edge = [];
    seeds.forEach((cells, n) => {
      for (const i of cells) owner[i] = n + 1;
      edge = edge.concat(Array.from(cells));
    });
    const reach = Math.round(Math.max(w, h) * part) * 2;
    for (let k = 0; k < reach && edge.length; k++) {
      const next = [];
      for (const i of edge)
        for (const j of [i - 1, i + 1, i - w, i + w])
          if (mask[j] && !owner[j]) {
            owner[j] = owner[i];
            next.push(j);
          }
      edge = next;
    }
    const boxes = seeds.map((_, n) => fit(box.cells.filter((i) => owner[i] === n + 1), d, w, h));
    if (boxes.every(neat)) return boxes;
  }
  return [box];
}

const turn = (b, x, y) => {
  const [c, s] = [Math.cos((b.angle * Math.PI) / 180), Math.sin((b.angle * Math.PI) / 180)];
  return [x * c + y * s, y * c - x * s];
};
/** 하늘이나 눈처럼 바탕과 같은 색이 있으면 사진 하나가 여러 덩어리로 나뉜다. 같은 사진인지 본다 */
function same(a, b, w) {
  const [big, small] = a.cells.length >= b.cells.length ? [a, b] : [b, a];
  let inside = 0;
  let n = 0;
  for (let k = 0; k < small.cells.length; k += 17, n++) {
    const [u, v] = turn(big, small.cells[k] % w, Math.floor(small.cells[k] / w));
    if (u > big.l && u < big.r && v > big.t && v < big.b) inside++;
  }
  if (inside > n * 0.3) return true;
  // 따로 놓은 사진은 기울기와 두 변이 모두 맞아떨어지지 않는다. 스캔 끝에 붙인 사진만은 우연히 맞을 수 있다
  if (Math.abs(a.angle - b.angle) > 0.4 || (Math.abs(a.angle) < 0.15 && Math.abs(b.angle) < 0.15)) return false;
  const near = (p, q) => Math.abs(p - q) < 3.5;
  return (near(a.l, b.l) && near(a.r, b.r)) || (near(a.t, b.t) && near(a.b, b.b));
}

/** 네모 안쪽 줄의 색을 읽어 남은 그림자와 흰 테두리의 두께를 잰다 */
function trim(box, img, bg, frame) {
  const { data, width: w, height: h } = img;
  const [c, s] = [Math.cos((box.angle * Math.PI) / 180), Math.sin((box.angle * Math.PI) / 180)];
  const [W, H] = [box.r - box.l, box.b - box.t];
  // 변에서 k 만큼 들어간 줄의 색
  const read = (side, k, inset) => {
    const flat = side === "t" || side === "b";
    const long = flat ? W : H;
    const n = clamp(Math.round(long / 2), 20, 400);
    const line = [];
    for (let j = 0; j < n; j++) {
      const p = inset + ((long - inset * 2) * (j + 0.5)) / n;
      const u = side === "l" ? box.l + k : side === "r" ? box.r - k : box.l + p;
      const v = side === "t" ? box.t + k : side === "b" ? box.b - k : box.t + p;
      const [x, y] = [Math.floor(u * c - v * s), Math.floor(u * s + v * c)];
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = (y * w + x) * 4;
      line.push([data[i], data[i + 1], data[i + 2]]);
    }
    if (!line.length) return null;
    const mid = [0, 1, 2].map((ch) => quantile(line.map((p) => p[ch]), 0.5));
    return { line, mid };
  };
  const away = (p, q) => Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2]));
  const share = (r, color, tol) => r.line.filter((p) => away(p, color) <= tol).length / r.line.length;
  const pale = (m) => Math.min(...m) > FRAME && Math.max(...m) - Math.min(...m) < 45;

  const cut = { l: 0, r: 0, t: 0, b: 0 };
  const short = Math.min(W, H);
  // 바탕과 비슷하고 줄 전체가 고른 띠는 사진 옆에 생긴 그림자다
  for (const side of "lrtb") {
    let k = 0.5;
    let last = 0;
    for (; k < Math.max(5, short * 0.012); k += 0.5) {
      const r = read(side, k, short * 0.03);
      if (r && (away(r.mid, bg) > 60 || Math.max(...r.mid) - Math.min(...r.mid) > 30 || share(r, r.mid, 9) < 0.93)) {
        // 맨 바깥 줄은 바탕과 섞여 고르지 않을 수 있다
        if (k < 2) continue;
        break;
      }
      last = k;
    }
    // 끝나지 않고 이어지면 그림자가 아니라 하늘이나 테두리다
    if (k < Math.max(5, short * 0.012)) cut[side] = last;
  }
  if (frame) {
    const depth = {};
    for (const side of "lrtb") {
      // 그림자가 테두리 위에 겹쳐 있으면 색이 고르게 이어지는 곳부터 테두리로 본다
      let from = cut[side] + 1.5;
      let ref = read(side, from, short * 0.03)?.mid;
      for (const end = from + 6; from < end; from++) {
        const next = read(side, from + 2, short * 0.03)?.mid;
        if (!ref || !next || away(ref, next) <= 3) break;
        ref = read(side, from + 1, short * 0.03)?.mid;
      }
      if (!ref || !pale(ref)) continue;
      const max = short * 0.28;
      let k = from;
      for (let miss = 0; k < max && miss < 2; k += 0.5) {
        const r = read(side, k, short * 0.03);
        // 테두리 줄의 양 끝도 테두리다. 그림이 시작되면 줄의 대부분이 한꺼번에 달라진다
        miss = !r || share(r, ref, 16) < 0.9 ? miss + 1 : 0;
      }
      const after = read(side, k + 2, short * 0.28);
      if (k < max && k > short * 0.012 && after && share(after, ref, 16) < 0.45) depth[side] = k;
    }
    if (Object.keys(depth).length > 1) Object.assign(cut, depth);
  }
  // 가장자리에 바탕이 한 줄 섞이지 않게 조금 안쪽에서 자른다
  for (const side of "lrtb") cut[side] += 0.8;
  return { ...box, l: box.l + cut.l, r: box.r - cut.r, t: box.t + cut.t, b: box.b - cut.b };
}

/**
 * @param {{ data: Uint8ClampedArray | Uint8Array, width: number, height: number }} img RGBA. 긴 변이 FIND_SIDE 이하
 * @param {{ single?: boolean, frame?: boolean }} o single: 사진이 한 장뿐이다. frame: 인화지의 흰 테두리도 없앤다
 * @returns {{ x: number, y: number, w: number, h: number, angle: number, doubt: boolean }[]} 가운데 좌표, 크기, 기울기(시계 방향 +)
 */
export function findPhotos(img, o = {}) {
  const { data, width: w, height: h } = img;
  const bg = paper(data, w, h);
  if (!bg) return [];
  const d = difference(data, w, h, bg);
  const noise = [];
  for (let i = 0; i < d.length; i += 7) if (d[i] < 24) noise.push(d[i]);
  const first = clamp(quantile(noise, 0.9) * 2, 10, 26);
  const long = Math.max(w, h);
  const least = w * h * 0.004;
  const big = (b) => b && Math.min(b.r - b.l, b.b - b.t) > long * 0.055;

  for (const level of [first, first * 1.6, first * 2.6]) {
    const mask = new Uint8Array(w * h);
    for (let y = EDGE; y < h - EDGE; y++) for (let x = EDGE; x < w - EDGE; x++) if (d[y * w + x] > level) mask[y * w + x] = 1;
    // 사진 속 밝은 틈을 메우고, 먼지와 가는 줄을 지운다
    const clean = open(brush(brush(mask, w, h, 3, 1), w, h, 3, 0), w, h, 4);
    const found = blobs(clean, w, h, least);
    let boxes = [];
    if (o.single && found.length) {
      const all = new Int32Array(found.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const cells of found) {
        all.set(cells, at);
        at += cells.length;
      }
      boxes = [fit(all, d, w, h)].filter(big);
    } else {
      boxes = found.map((cells) => fit(cells, d, w, h)).filter(Boolean);
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++)
          if (same(boxes[i], boxes[j], w)) {
            const both = new Int32Array(boxes[i].cells.length + boxes[j].cells.length);
            both.set(boxes[i].cells);
            both.set(boxes[j].cells, boxes[i].cells.length);
            const joined = fit(both, d, w, h);
            if (!joined) continue;
            boxes.splice(j, 1);
            boxes[i] = { ...joined, whole: true };
            i = -1;
            break;
          }
      boxes = boxes.filter(big).flatMap((b) => split(b, d, w, h, least));
    }
    // 스캔 전체가 한 덩어리면 바탕의 얼룩까지 잡은 것이다. 기준을 높여 다시 본다
    if (boxes.some((b) => (b.r - b.l) * (b.b - b.t) > w * h * 0.97)) continue;
    if (!boxes.length) continue;
    return boxes
      .map((b) => {
        const { l, r, t, b: bottom, angle } = trim(b, img, bg, o.frame !== false);
        const [u, v] = [(l + r) / 2, (t + bottom) / 2];
        const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
        return { x: u * c - v * s, y: u * s + v * c, w: r - l, h: bottom - t, angle, doubt: b.fill < 0.88 || b.fill > 1.08 };
      })
      .sort((a, b) => (Math.abs(a.y - b.y) > Math.min(a.h, b.h) / 2 ? a.y - b.y : a.x - b.x));
  }
  return [];
}
