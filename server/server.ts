// Ermald repo server — standalone Bun. Same API as the zo.space routes.
//
//   bun server.ts [port] [uploads-dir]
//
//   GET  /api/ermald/catalog           JSON list of every *.sapp
//   POST /api/ermald/upload?name=x     the .sapp as a raw binary body, or as
//                                      JSON { name, data } with base64 in data
//                                      (the app's fetch can only send strings)
//                                      -> stored as <app-id>.sapp
//   GET  /api/ermald/app/<file>        download a package
//   GET  /api/ermald/app/<file>?file=icon[&px=60]   its icon.png, extracted
//                                          from the zip; px= gives a copy
//                                          resized to exactly that size
//
// The server reads app.json and icon.png straight out of each uploaded zip,
// so uploads carry their own metadata. No database.

import { inflateRawSync, inflateSync, deflateSync } from "node:zlib";
import { readdirSync, readFileSync, statSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.PORT || process.argv[2] || 8080);
const UPLOAD_DIR = process.env.UPLOAD_DIR || process.argv[3] || join(import.meta.dir, "uploads");
const ICON_CACHE = join(UPLOAD_DIR, ".icons");
mkdirSync(ICON_CACHE, { recursive: true });
const MAX_BYTES = 100 * 1024 * 1024;
mkdirSync(UPLOAD_DIR, { recursive: true });

function zipEntry(buf: Uint8Array, want: string): Uint8Array | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  }
  if (e < 0) return null;
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) return null;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    if (name === want) {
      const ln = dv.getUint16(local + 26, true);
      const le = dv.getUint16(local + 28, true);
      const start = local + 30 + ln + le;
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data;
      try { return new Uint8Array(inflateRawSync(data)); } catch { return null; }
    }
    p += 46 + nameLen + extraLen + commLen;
  }
  return null;
}

function listSapps() {
  return readdirSync(UPLOAD_DIR)
    .filter((f) => f.endsWith(".sapp"))
    .map((name) => {
      const path = join(UPLOAD_DIR, name);
      const st = statSync(path);
      return { name, path, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function meta(f: { name: string; path: string; size: number; mtime: number }) {
  try {
    const buf = new Uint8Array(readFileSync(f.path));
    const raw = zipEntry(buf, "app.json");
    const app: any = raw ? JSON.parse(new TextDecoder().decode(raw)) : {};
    return {
      file: f.name,
      id: app.id || f.name.replace(/\.sapp$/, ""),
      name: app.name || f.name,
      version: app.version || "?",
      build: app.build || 1,
      genre: app.genre || "",
      description: app.description || "",
      minSpring: app.minSpring || 1,
      hasIcon: !!zipEntry(buf, "icon.png"),
      size: f.size,
      uploaded: new Date(f.mtime).toISOString(),
      iconUrl: `/api/ermald/app/${f.name}?file=icon`,
      sappUrl: `/api/ermald/app/${f.name}`,
    };
  } catch {
    return null;
  }
}

// ---- minimal PNG decode / box-resize / encode (RGBA8, non-interlaced) ----

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}

function decodePNG(buf: Uint8Array): { w: number; h: number; px: Uint8Array } | null {
  try {
    if (buf.length < 8) return null;
    for (let i = 0; i < 8; i++) if (buf[i] !== PNG_SIG[i]) return null;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const td = new TextDecoder();
    let p = 8;
    let w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0;
    let palette: Uint8Array | null = null, trns: Uint8Array | null = null;
    const idats: Uint8Array[] = [];
    while (p + 12 <= buf.length) {
      const len = dv.getUint32(p, false);
      const type = td.decode(buf.subarray(p + 4, p + 8));
      const d0 = p + 8, d1 = d0 + len;
      if (type === "IHDR") {
        w = dv.getUint32(d0, false);
        h = dv.getUint32(d0 + 4, false);
        bitDepth = buf[d0 + 8];
        colorType = buf[d0 + 9];
        interlace = buf[d0 + 12];
      } else if (type === "PLTE") palette = buf.slice(d0, d1);
      else if (type === "tRNS") trns = buf.slice(d0, d1);
      else if (type === "IDAT") idats.push(buf.slice(d0, d1));
      else if (type === "IEND") break;
      p = d1 + 4;
    }
    if (!w || !h || w * h > 4096 * 4096) return null;
    if (bitDepth !== 8 || interlace !== 0) return null;
    const okColor = colorType === 0 || colorType === 2 || colorType === 3 || colorType === 6;
    if (!okColor || (colorType === 3 && !palette)) return null;
    let total = 0;
    idats.forEach((d) => (total += d.length));
    const cat = new Uint8Array(total);
    let o = 0;
    idats.forEach((d) => { cat.set(d, o); o += d.length; });
    const raw = inflateSync(cat);
    const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
    const stride = w * ch;
    if (raw.length < h * (stride + 1)) return null;
    const px = new Uint8Array(w * h * 4);
    const prev = new Uint8Array(stride);
    let q = 0;
    for (let y = 0; y < h; y++) {
      const f = raw[q++];
      const line = raw.subarray(q, q + stride);
      q += stride;
      const cur = new Uint8Array(stride);
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? cur[x - ch] : 0;
        const b = prev[x];
        const c = x >= ch ? prev[x - ch] : 0;
        let v = line[x];
        if (f === 1) v += a;
        else if (f === 2) v += b;
        else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        cur[x] = v & 255;
      }
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, al = 255;
        if (colorType === 6) { r = cur[x * 4]; g = cur[x * 4 + 1]; b = cur[x * 4 + 2]; al = cur[x * 4 + 3]; }
        else if (colorType === 2) { r = cur[x * 3]; g = cur[x * 3 + 1]; b = cur[x * 3 + 2]; }
        else if (colorType === 0) { r = g = b = cur[x]; }
        else {
          const idx = cur[x];
          r = palette![idx * 3]; g = palette![idx * 3 + 1]; b = palette![idx * 3 + 2];
          al = trns && idx < trns.length ? trns[idx] : 255;
        }
        const o2 = (y * w + x) * 4;
        px[o2] = r; px[o2 + 1] = g; px[o2 + 2] = b; px[o2 + 3] = al;
      }
      prev.set(cur);
    }
    return { w, h, px };
  } catch {
    return null;
  }
}

function resizeRGBA(px: Uint8Array, w: number, h: number, tw: number, th: number): Uint8Array {
  const out = new Uint8Array(tw * th * 4);
  for (let ty = 0; ty < th; ty++) {
    const y0 = Math.floor((ty * h) / th);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h) / th));
    for (let tx = 0; tx < tw; tx++) {
      const x0 = Math.floor((tx * w) / tw);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w) / tw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = y0; y < y1 && y < h; y++) {
        for (let x = x0; x < x1 && x < w; x++) {
          const o = (y * w + x) * 4;
          const al = px[o + 3] / 255;
          r += px[o] * al; g += px[o + 1] * al; b += px[o + 2] * al;
          a += al; n++;
        }
      }
      const o2 = (ty * tw + tx) * 4;
      if (a > 0.001) {
        out[o2] = Math.round(r / a);
        out[o2 + 1] = Math.round(g / a);
        out[o2 + 2] = Math.round(b / a);
        out[o2 + 3] = Math.round((255 * a) / n);
      }
    }
  }
  return out;
}

function encodePNG(px: Uint8Array, w: number, h: number): Uint8Array {
  const stride = w * 4;
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(px.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, w, false);
  idv.setUint32(4, h, false);
  ihdr[8] = 8; ihdr[9] = 6;
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };
  const parts = [
    new Uint8Array(PNG_SIG),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  let total = 0;
  parts.forEach((q) => (total += q.length));
  const out = new Uint8Array(total);
  let o = 0;
  parts.forEach((q) => { out.set(q, o); o += q.length; });
  return out;
}

// A package icon at an exact pixel size, cached on disk. Table-row art draws
// at an image's own size, so rows need small copies of the icons.
function iconResponse(icon: Uint8Array, file: string, pxWanted: number): Response {
  const headers = { "Content-Type": "image/png" };
  if (!(pxWanted >= 8 && pxWanted <= 256)) {
    return new Response(icon as unknown as BodyInit, { headers });
  }
  const cache = join(ICON_CACHE, `${file}.${pxWanted}.png`);
  try {
    const cached = new Uint8Array(readFileSync(cache));
    return new Response(cached as unknown as BodyInit, { headers });
  } catch {}
  const small = (() => {
    try {
      const img = decodePNG(icon);
      if (!img) return null;
      return encodePNG(resizeRGBA(img.px, img.w, img.h, pxWanted, pxWanted), pxWanted, pxWanted);
    } catch {
      return null;
    }
  })();
  if (!small) {
    return new Response(icon as unknown as BodyInit, { headers });
  }
  try { writeFileSync(cache, small); } catch {}
  return new Response(small as unknown as BodyInit, { headers });
}

const jsonHeaders = { "Content-Type": "application/json" };

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/api/ermald/catalog" && req.method === "GET") {
      const apps = listSapps().map(meta).filter(Boolean);
      return new Response(JSON.stringify({ store: "Ermald", count: apps.length, apps }), { headers: jsonHeaders });
    }

    if (path === "/api/ermald/upload" && req.method === "POST") {
      const len = Number(req.headers.get("content-length") || "0");
      if (!len || len > MAX_BYTES) {
        return new Response(JSON.stringify({ error: `Body required, up to ${MAX_BYTES} bytes` }), { status: 413, headers: jsonHeaders });
      }
      let raw: Uint8Array;
      if ((req.headers.get("content-type") || "").includes("application/json")) {
        let j: any;
        try { j = await req.json(); } catch {
          return new Response(JSON.stringify({ error: "Body isn't valid JSON" }), { status: 400, headers: jsonHeaders });
        }
        const b64 = typeof j?.data === "string" ? j.data.replace(/\s+/g, "") : "";
        raw = new Uint8Array(Buffer.from(b64, "base64"));
        if (!raw.length) return new Response(JSON.stringify({ error: "No base64 data in `data`" }), { status: 400, headers: jsonHeaders });
      } else {
        raw = new Uint8Array(await req.arrayBuffer());
      }
      if (raw.length < 4 || new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true) !== 0x04034b50) {
        return new Response(JSON.stringify({ error: "Not a zip/.sapp file" }), { status: 400, headers: jsonHeaders });
      }
      const appRaw = zipEntry(raw, "app.json");
      if (!appRaw) return new Response(JSON.stringify({ error: "No app.json inside" }), { status: 400, headers: jsonHeaders });
      let app: any;
      try { app = JSON.parse(new TextDecoder().decode(appRaw)); } catch {
        return new Response(JSON.stringify({ error: "app.json is not valid JSON" }), { status: 400, headers: jsonHeaders });
      }
      if (!app.id || !/^[a-zA-Z0-9.]+$/.test(app.id)) {
        return new Response(JSON.stringify({ error: "app.json has no valid id" }), { status: 400, headers: jsonHeaders });
      }
      const safe = `${app.id}.sapp`;
      const tmp = join(UPLOAD_DIR, safe + ".part");
      writeFileSync(tmp, raw);
      renameSync(tmp, join(UPLOAD_DIR, safe));
      try { rmSync(tmp, { force: true }); } catch {}
      return new Response(JSON.stringify({ ok: true, stored: safe, id: app.id, name: app.name, version: app.version, size: raw.length }), { headers: jsonHeaders });
    }

    const m = path.match(/^\/api\/ermald\/app\/([a-zA-Z0-9._]+\.sapp)$/);
    if (m && req.method === "GET") {
      let buf: Uint8Array;
      try {
        buf = new Uint8Array(readFileSync(join(UPLOAD_DIR, m[1])));
      } catch {
        return new Response(JSON.stringify({ error: "No such app" }), { status: 404, headers: jsonHeaders });
      }
      if (url.searchParams.get("file") === "icon") {
        const icon = zipEntry(buf, "icon.png");
        if (!icon) return new Response(JSON.stringify({ error: "No icon" }), { status: 404, headers: jsonHeaders });
        const px = parseInt(url.searchParams.get("px") || "", 10);
        return iconResponse(icon, m[1], isNaN(px) ? 0 : px);
      }
      return new Response(buf as unknown as BodyInit, {
        headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${m[1]}"` },
      });
    }

    return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: jsonHeaders });
  },
});

console.log(`Ermald repo on http://localhost:${PORT} — uploads in ${UPLOAD_DIR}`);
