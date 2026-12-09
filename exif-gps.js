// JPEG の Exif に位置情報を読み書きする(再圧縮しない)。ブラウザと Node の両方で使う。
(function (root) {
  "use strict";
  const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
  const ascii = (b, at, n) => String.fromCharCode.apply(null, b.subarray(at, at + n));

  function segments(b) {
    if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error("JPEG ではありません。");
    const list = [];
    let p = 2;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xff) throw new Error("JPEG の構造が壊れています。");
      const marker = b[p + 1];
      if (marker === 0xff) { p++; continue; }
      if (marker === 0xda) return list;              // 画像データの開始
      const len = (b[p + 2] << 8) | b[p + 3];
      if (len < 2 || p + 2 + len > b.length) throw new Error("JPEG の構造が壊れています。");
      list.push({ marker, start: p, end: p + 2 + len });
      p += 2 + len;
    }
    throw new Error("JPEG の画像データがありません。");
  }

  const isExif = (b, s) => s.marker === 0xe1 && ascii(b, s.start + 4, 6) === "Exif\0\0";

  function tiffView(t) {
    const little = t[0] === 0x49 && t[1] === 0x49;
    if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) throw new Error("Exif が壊れています。");
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    return {
      little,
      u16: (o) => v.getUint16(o, little),
      u32: (o) => v.getUint32(o, little),
    };
  }

  function readIfd(t, r, offset) {
    if (offset < 8 || offset + 2 > t.length) throw new Error("Exif が壊れています。");
    const count = r.u16(offset);
    const end = offset + 2 + count * 12;
    if (end + 4 > t.length) throw new Error("Exif が壊れています。");
    const entries = [];
    for (let i = 0; i < count; i++) {
      const at = offset + 2 + i * 12;
      const type = r.u16(at + 2);
      const size = (SIZES[type] || 0) * r.u32(at + 4);
      const valueAt = size > 4 ? r.u32(at + 8) : at + 8;
      entries.push({ tag: r.u16(at), type, size, at, valueAt, raw: t.slice(at, at + 12) });
    }
    return { offset, end: end + 4, entries, next: r.u32(end) };
  }

  const inside = (t, e) => e.size > 0 && e.valueAt + e.size <= t.length;

  function readInfo(bytes) {
    const info = { gps: null, date: "" };
    const seg = segments(bytes).find((s) => isExif(bytes, s));
    if (!seg) return info;
    const t = bytes.subarray(seg.start + 10, seg.end);
    const r = tiffView(t);
    const ifd0 = readIfd(t, r, r.u32(4));
    const exif = ifd0.entries.find((e) => e.tag === 0x8769);
    if (exif) {
      const d = readIfd(t, r, r.u32(exif.at + 8)).entries.find((e) => e.tag === 0x9003);
      if (d && inside(t, d)) info.date = ascii(t, d.valueAt, d.size).replace(/\0.*$/, "");
    }
    const ptr = ifd0.entries.find((e) => e.tag === 0x8825);
    if (!ptr) return info;
    const tags = {};
    readIfd(t, r, r.u32(ptr.at + 8)).entries.forEach((e) => { tags[e.tag] = e; });
    const degrees = (e) => {
      if (!e || e.type !== 5 || e.size !== 24 || !inside(t, e)) return null;
      let total = 0;
      for (let i = 0; i < 3; i++) {
        const den = r.u32(e.valueAt + i * 8 + 4);
        if (!den) return null;
        total += r.u32(e.valueAt + i * 8) / den / Math.pow(60, i);
      }
      return total;
    };
    const lat = degrees(tags[2]), lon = degrees(tags[4]);
    if (lat !== null && lon !== null && tags[1] && tags[3]) {
      info.gps = [ascii(t, tags[1].valueAt, 1) === "S" ? -lat : lat,
                  ascii(t, tags[3].valueAt, 1) === "W" ? -lon : lon];
    }
    return info;
  }

  // TIFF 部分の末尾に新しい GPS IFD と IFD0 を足す。
  // 既存のデータは動かさないので、メーカーノートなどの参照は壊れない。
  function buildTiff(old, lat, lon) {
    const t = old.slice();
    const r = tiffView(t);
    const little = r.little;
    const ifd0 = readIfd(t, r, r.u32(4));
    const ptr = ifd0.entries.find((e) => e.tag === 0x8825);
    let kept = [];
    if (ptr) {
      const gps = readIfd(t, r, r.u32(ptr.at + 8));
      // 版・緯度・経度・高度(0〜6)と測位誤差(31)は入れ替える。古い値は消しておく
      const drop = (e) => e.tag <= 6 || e.tag === 31;
      kept = gps.entries.filter((e) => !drop(e));
      gps.entries.filter(drop).forEach((e) => {
        if (e.size > 4 && inside(t, e)) t.fill(0, e.valueAt, e.valueAt + e.size);
      });
      t.fill(0, gps.offset, gps.end);
    }

    const gpsAt = t.length + (t.length & 1);
    const gpsCount = 5 + kept.length;
    const dataAt = gpsAt + 2 + gpsCount * 12 + 4;
    const ifdAt = dataAt + 48;
    const others = ifd0.entries.filter((e) => e.tag !== 0x8825);
    const total = ifdAt + 2 + (others.length + 1) * 12 + 4;
    const out = new Uint8Array(total);
    out.set(t);
    const v = new DataView(out.buffer);
    const u16 = (o, x) => v.setUint16(o, x, little);
    const u32 = (o, x) => v.setUint32(o, x, little);

    const entry = (tag, type, count, value) => {
      const raw = new Uint8Array(12);
      const d = new DataView(raw.buffer);
      d.setUint16(0, tag, little);
      d.setUint16(2, type, little);
      d.setUint32(4, count, little);
      if (typeof value === "number") d.setUint32(8, value, little);
      else raw.set(value, 8);
      return { tag, raw };
    };
    const writeIfd = (at, entries, next) => {
      entries.sort((a, b) => a.tag - b.tag);
      u16(at, entries.length);
      entries.forEach((e, i) => out.set(e.raw, at + 2 + i * 12));
      u32(at + 2 + entries.length * 12, next);
    };
    const writeDegrees = (at, value) => {
      let rest = Math.round(Math.abs(value) * 3600 * 10000);   // 1/10000 秒単位
      const sec = rest % 600000; rest = (rest - sec) / 600000;
      const parts = [[Math.floor(rest / 60), 1], [rest % 60, 1], [sec, 10000]];
      parts.forEach(([n, d], i) => { u32(at + i * 8, n); u32(at + i * 8 + 4, d); });
    };

    writeDegrees(dataAt, lat);
    writeDegrees(dataAt + 24, lon);
    writeIfd(gpsAt, [
      entry(0, 1, 4, [2, 3, 0, 0]),
      entry(1, 2, 2, [lat < 0 ? 83 : 78, 0]),        // S / N
      entry(2, 5, 3, dataAt),
      entry(3, 2, 2, [lon < 0 ? 87 : 69, 0]),        // W / E
      entry(4, 5, 3, dataAt + 24),
      ...kept,
    ], 0);
    writeIfd(ifdAt, [...others, entry(0x8825, 4, 1, gpsAt)], ifd0.next);
    u32(4, ifdAt);
    return out;
  }

  const emptyTiff = () => new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]);

  // iPhone の HDR 写真などは MPF に 1 枚目の大きさを持つので、増えた分を足す。
  // MPF が Exif より前にある場合は、2 枚目以降の位置(MPF からの距離)もずれるので直す
  function fixMpf(out, seg, delta, shiftOffsets) {
    const t = out.subarray(seg.start + 8, seg.end);
    const r = tiffView(t);
    const e = readIfd(t, r, r.u32(4)).entries.find((x) => x.tag === 0xb002);
    if (!e || !inside(t, e)) return;
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const add = (at) => {
      const x = v.getUint32(at, r.little);
      if (x) v.setUint32(at, x + delta, r.little);   // 0 は「指定なし」や 1 枚目
    };
    add(e.valueAt + 4);
    if (shiftOffsets) {
      for (let i = 16; i + 16 <= e.size; i += 16) add(e.valueAt + i + 8);
    }
  }

  function writeGps(bytes, lat, lon) {
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error("緯度・経度が範囲外です。");
    const segs = segments(bytes);
    const seg = segs.find((s) => isExif(bytes, s));
    const tiff = buildTiff(seg ? bytes.subarray(seg.start + 10, seg.end) : emptyTiff(), lat, lon);
    const len = tiff.length + 8;
    if (len > 0xffff) throw new Error("Exif が大きすぎて追記できません。");
    const app1 = new Uint8Array(len + 2);
    app1.set([0xff, 0xe1, len >> 8, len & 255, 69, 120, 105, 102, 0, 0]);
    app1.set(tiff, 10);
    let from, to;
    if (seg) { from = seg.start; to = seg.end; }
    else { from = to = segs.length && segs[0].marker === 0xe0 ? segs[0].end : 2; }
    const out = new Uint8Array(bytes.length - (to - from) + app1.length);
    out.set(bytes.subarray(0, from));
    out.set(app1, from);
    out.set(bytes.subarray(to), from + app1.length);
    const delta = app1.length - (to - from);
    segments(out).forEach((s) => {
      if (s.marker === 0xe2 && ascii(out, s.start + 4, 4) === "MPF\0") fixMpf(out, s, delta, s.start < from);
    });
    return out;
  }

  // 「35.6, 139.7」・度分秒・Google マップの URL から [緯度, 経度] を返す。読めなければ null
  function parseLocation(text) {
    let s = String(text || "").trim();
    try { s = decodeURIComponent(s); } catch (e) { /* そのまま使う */ }
    s = s.replace(/[，、]/g, ",").replace(/　/g, " ");
    const N = "([-+]?\\d+(?:\\.\\d+)?)";
    let pair = null;
    if (s.includes("://")) {
      const pins = [...s.matchAll(new RegExp(`!3d${N}!4d${N}`, "g"))];
      const m = pins.pop() ||
        s.match(new RegExp(`[?&](?:q|query|ll|destination|coordinate)=(?:loc:)?${N},[\\s+]*${N}`)) ||
        s.match(new RegExp(`/(?:search|place)/${N},[\\s+]*${N}`)) ||
        s.match(new RegExp(`@${N},${N}`));
      if (m) pair = [+m[1], +m[2]];
    } else {
      const dms = [...s.matchAll(/(\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|″|'')\s*)?([NSEW])/gi)];
      if (dms.length === 2) {
        let lat = null, lon = null;
        dms.forEach((m) => {
          const ref = m[4].toUpperCase();
          const x = (+m[1] + +(m[2] || 0) / 60 + +(m[3] || 0) / 3600) * ("SW".includes(ref) ? -1 : 1);
          if ("NS".includes(ref)) lat = x; else lon = x;
        });
        if (lat !== null && lon !== null) pair = [lat, lon];
      } else {
        const m = s.match(new RegExp(`^\\(?\\s*${N}\\s*(?:,|\\s)\\s*${N}\\s*\\)?$`));
        if (m) pair = [+m[1], +m[2]];
      }
    }
    return pair && Math.abs(pair[0]) <= 90 && Math.abs(pair[1]) <= 180 ? pair : null;
  }

  const api = { readInfo, writeGps, parseLocation };
  if (typeof module !== "undefined") module.exports = api;
  else root.ExifGps = api;
})(this);
