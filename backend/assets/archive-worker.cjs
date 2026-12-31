/** Worker of src/services/files/archive.ts: lists an archive or unpacks one entry, in memory only. */
const { parentPort, workerData } = require('worker_threads');
const zlib = require('zlib');
const SevenZip = require('7z-wasm');

const { data, list, extract, maxEntries, maxBytes } = workerData;
const MAX_TAR = 300 * 1024 * 1024;

class Stop extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** One run of 7-Zip on `input`. A fresh instance each time: its state does not survive callMain. */
async function run(input, args, limit) {
  const out = [];
  const zip = await SevenZip({ print: (l) => out.push(l), printErr: (l) => out.push(l), stdin: () => null, quit: () => undefined });
  zip.FS.mkdir('/work');
  zip.FS.mkdir('/out');
  zip.FS.chdir('/work');
  zip.FS.writeFile('/work/a', input);
  let written = 0;
  let tooBig = false;
  const write = zip.FS.write;
  zip.FS.write = function (stream, buffer, offset, length, ...rest) {
    if (String(stream.path || '').startsWith('/out')) {
      written += length; // counted here: the size an archive declares may be a lie
      if (written > limit) {
        tooBig = true;
        throw new zip.FS.ErrnoError(51);
      }
    }
    return write.call(this, stream, buffer, offset, length, ...rest);
  };
  try {
    zip.callMain(args);
  } catch (e) {
    if (!tooBig && !(e && e.name === 'ExitStatus')) throw e;
  }
  if (tooBig) throw new Stop('TOO_BIG');
  return { zip, text: out.join('\n') };
}

const assertReadable = (text) => {
  if (/Wrong password|Enter password|Cannot open encrypted archive/i.test(text)) throw new Stop('PASSWORD');
};

async function listing(input) {
  // -p with a dummy password: never wait for one on stdin.
  const { text } = await run(input, ['l', '-slt', '-sccUTF-8', '-p-', 'a'], maxBytes);
  assertReadable(text);
  const cut = text.indexOf('\n----------');
  if (cut < 0) throw new Stop('DAMAGED');
  const type = (/^Type = (.+)$/m.exec(text.slice(0, cut)) || [])[1] || '';
  const entries = [];
  for (const block of text.slice(cut + 11).split(/\n\s*\n/)) {
    const p = {};
    for (const line of block.split('\n')) {
      const i = line.indexOf(' = ');
      if (i > 0) p[line.slice(0, i).trim()] = line.slice(i + 3);
      else if (line.trimEnd().endsWith(' =')) p[line.trimEnd().slice(0, -2).trim()] = '';
    }
    if (p.Path === undefined) continue;
    const folder = p.Folder === '+' || /^D/.test(p.Attributes || '');
    entries.push({
      path: p.Path.replace(/\\/g, '/'),
      size: Number(p.Size) || 0,
      packed: p['Packed Size'] ? Number(p['Packed Size']) : null,
      modified: p.Modified ? p.Modified.slice(0, 19) : null,
      folder,
      encrypted: p.Encrypted === '+',
    });
  }
  return { type, entries };
}

/** A .tar.gz is a tar inside a gzip: open the inner one, as every file manager does. */
function innerTar(input) {
  if (!(input[0] === 0x1f && input[1] === 0x8b)) return null;
  let tar;
  try {
    tar = zlib.gunzipSync(input, { maxOutputLength: MAX_TAR });
  } catch (e) {
    if (e && e.code === 'ERR_BUFFER_TOO_LARGE') return null; // listed as one packed file
    throw new Stop('DAMAGED');
  }
  return tar.length > 262 && tar.toString('latin1', 257, 262) === 'ustar' ? tar : null;
}

(async () => {
  const input = innerTar(Buffer.from(data)) || data;
  if (list) {
    const { entries } = await listing(input);
    const files = entries.filter((e) => !e.folder);
    parentPort.postMessage({
      ok: true,
      listing: { entries: entries.slice(0, maxEntries), total: entries.length, totalSize: files.reduce((s, e) => s + e.size, 0), encrypted: files.some((e) => e.encrypted) },
    });
    return;
  }
  const { entries } = await listing(input);
  const index = entries.findIndex((e) => e.path === extract && !e.folder);
  if (index < 0) throw new Stop('MISSING');
  if (entries[index].encrypted) throw new Stop('PASSWORD');
  if (entries[index].size > maxBytes) throw new Stop('TOO_BIG');
  // "e" ignores folders, so the entry lands directly in /out whatever its path says. Wildcards are off and
  // options ended by "--": the name can be neither a pattern (*) nor an option (-x).
  const { zip, text } = await run(input, ['e', '-y', '-p-', '-o/out', '-spd', '-scsUTF-8', 'a', '--', extract], maxBytes);
  assertReadable(text);
  const names = zip.FS.readdir('/out').filter((n) => n !== '.' && n !== '..');
  if (names.length !== 1) throw new Stop(names.length ? 'MISSING' : 'DAMAGED');
  if (/^ERROR/m.test(text)) throw new Stop('DAMAGED');
  parentPort.postMessage({ ok: true, data: zip.FS.readFile(`/out/${names[0]}`) });
})().catch((e) => parentPort.postMessage({ ok: false, code: e instanceof Stop ? e.code : 'DAMAGED' }));
