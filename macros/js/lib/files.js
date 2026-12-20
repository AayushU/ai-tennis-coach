// Dependency-free readers for the two file types in a nutrition-app data export:
//  - CSV (RFC 4180 with quoted fields)
//  - XLSX (a zip of XML parts; we read cell values only)
// Works in browsers (Safari 16.4+) and Node 18+ (both provide DecompressionStream).

export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = '', i = 0, inQ = false;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQ = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** rows[][] with a header row -> array of objects keyed by header. */
export function toObjects(rows) {
  if (!rows.length) return [];
  const head = rows[0].map((h) => String(h ?? '').trim());
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => c == null || c === '')) continue;
    const o = {};
    for (let c = 0; c < head.length; c++) if (head[c]) o[head[c]] = row[c] ?? null;
    out.push(o);
  }
  return out;
}

// ---------- zip ----------
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Returns Map(filename -> async () => Uint8Array). */
export function zipEntries(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip/xlsx file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = new Map();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    out.set(name, async () => {
      const ln = dv.getUint16(local + 26, true), le = dv.getUint16(local + 28, true);
      const start = local + 30 + ln + le;
      const data = u8.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return inflateRaw(data);
      throw new Error('Unsupported zip compression method ' + method);
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---------- xlsx ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unxml(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}
const attr = (s, name) => { const m = s.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)); return m ? unxml(m[1]) : null; };
function textOf(xml) {
  // concatenate all <t> runs (plain or rich text); ignore phonetic runs <rPh>
  xml = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) out += unxml(m[1]);
  return out;
}
function colIndex(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64); else if (c >= 97 && c <= 122) n = n * 26 + (c - 96); else break;
  }
  return n - 1;
}

/**
 * Read an .xlsx workbook. Returns { sheetName: rows[][] } where cells are strings, numbers, booleans or null.
 * Date cells come back as Excel serial numbers (see dates.parseAnyDate).
 */
export async function readXlsx(buf) {
  const zip = zipEntries(buf);
  const dec = new TextDecoder();
  const read = async (name) => { const f = zip.get(name); return f ? dec.decode(await f()) : null; };

  const wbXml = await read('xl/workbook.xml');
  if (!wbXml) throw new Error('Not an Excel workbook');
  const relsXml = (await read('xl/_rels/workbook.xml.rels')) || '';
  const rels = {};
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) rels[attr(m[1], 'Id')] = attr(m[1], 'Target');

  const shared = [];
  const ssXml = await read('xl/sharedStrings.xml');
  if (ssXml) for (const m of ssXml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\s*\/>/g)) shared.push(m[1] ? textOf(m[1]) : '');

  const sheets = {};
  for (const m of wbXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = attr(m[1], 'name');
    const rid = attr(m[1], 'r:id') || attr(m[1], 'id');
    let target = rels[rid];
    if (!target) continue;
    target = target.replace(/^\/?(xl\/)?/, 'xl/');
    const xml = await read(target);
    sheets[name] = xml ? parseSheet(xml, shared) : [];
  }
  return sheets;
}

function parseSheet(xml, shared) {
  const rows = [];
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rm, auto = 0;
  while ((rm = rowRe.exec(xml))) {
    const rAttr = attr(rm[1], 'r');
    const ri = rAttr ? Number(rAttr) - 1 : auto;
    auto = ri + 1;
    const row = [];
    if (rm[2]) {
      cellRe.lastIndex = 0;
      let cm, ci = 0;
      while ((cm = cellRe.exec(rm[2]))) {
        const ref = attr(cm[1], 'r');
        if (ref) ci = colIndex(ref);
        const t = attr(cm[1], 't');
        const inner = cm[2] || '';
        let val = null;
        if (t === 'inlineStr') val = textOf(inner);
        else {
          const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
          if (vm) {
            const raw = unxml(vm[1]);
            if (t === 's') val = shared[Number(raw)] ?? '';
            else if (t === 'str' || t === 'e') val = raw;
            else if (t === 'b') val = raw === '1';
            else { const num = Number(raw); val = Number.isFinite(num) ? num : raw; }
          }
        }
        if (val === '') val = null;
        while (row.length < ci) row.push(null);
        row[ci] = val;
        ci++;
      }
    }
    while (rows.length < ri) rows.push([]);
    rows[ri] = row;
  }
  return rows;
}

/**
 * The day an export file was made, read from the timestamp in its name (…-20301231235959.csv).
 * Null when the name carries none, or one that is not a real date or lies after `latest` (pass today).
 */
export function exportDayFromName(name, latest = null) {
  const m = String(name || '').match(/(?:^|\D)(20\d\d)(\d\d)(\d\d)\d{6}(?:\D|$)/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d, 12);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  return latest && day > latest ? null : day;
}
