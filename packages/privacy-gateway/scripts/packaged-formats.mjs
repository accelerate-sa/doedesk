/**
 * Puts a file of every kind DoeDesk de-identifies through an installed app's own server, on the
 * system the app was built for. How to run it, and why no test stands in for it: "File check" in
 * docs/operations/doedesk-release.md.
 */
// `[--server <bin.mjs>]` `[--samples <folder>]` your own files too, `[--out <folder>]` keeps the
// copies and pages, `[--keep]` keeps the server's home. Exit 0 only when every row passed.
// The server runs on a home and port of its own; reading and detection are stood in for here.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};

/** Where a packaged app keeps its server, beside the program this script is run with. */
const packagedServer = () => {
  const beside = NodePath.dirname(process.execPath);
  return [
    NodePath.join(beside, "resources", "server.asar"),
    NodePath.join(beside, "resources", "app.asar"),
    NodePath.join(beside, "..", "Resources", "app.asar"),
  ]
    .map((root) => NodePath.join(root, "apps", "server", "dist", "bin.mjs"))
    .find((entry) => NodeFS.existsSync(entry));
};
const serverEntry = NodePath.resolve(flag("--server") ?? packagedServer() ?? "");
if (!NodeFS.existsSync(serverEntry) || !NodeFS.statSync(serverEntry).isFile()) {
  console.error("No server found beside this program. Name one: --server <bin.mjs>");
  process.exit(2);
}
const samplesFolder = flag("--samples");
const outFolder = flag("--out");
if (outFolder !== undefined) NodeFS.mkdirSync(outFolder, { recursive: true });

// The app's own libraries, from where the server finds them: the files are built, and the
// answers looked at, with what the app carries.
const appRequire = NodeModule.createRequire(NodeURL.pathToFileURL(serverEntry).href);
const sharp = appRequire("sharp");

// Made-up values. The name is what the stand-in detector finds; the phone number is found by
// the patterns the app carries, and is the value each file has redacted.
const NAME = "Sami Alharbi";
const ARABIC_NAME = "سامي الحربي";
const PHONE = "0551234567";
const NAMES = [NAME, ARABIC_NAME];
const STAND_IN = /DOE_PERSON_[A-HJ-NP-Z2-9]{5}/u;
const REDACTED = "[REDACTED]";

// A page is words painted as grey blocks, and the stand-in reader reads the blocks still grey:
// the test kit's way (`src/redaction/testkit.ts`), so a painted picture reads as a real one would.
const WIDTH = 1000;
const HEIGHT = 600;
const GREY = 128;

const line = (y, texts) => {
  let x = 60;
  return texts.map((text) => {
    const word = { text, x, y, width: Math.max(14, text.length * 12), height: 22 };
    x += word.width + 16;
    return word;
  });
};
const WORDS = [
  ...line(80, ["Contract", "of", "Sami", "Alharbi", "ends", "in", "March"]),
  ...line(140, ["Call", PHONE, "after", "noon"]),
];
const HIDDEN = new Set(["Sami", "Alharbi", PHONE]);

// A QR code holding a made-up link, drawn large: every picture is searched for codes, and this
// one shows that the decoder the app carries loads.
const QR = [
  "11111110000111101001001111111",
  "10000010101010111001101000001",
  "10111010010011101010001011101",
  "10111010011111110011001011101",
  "10111010110110101111001011101",
  "10000010011101011101001000001",
  "11111110101010101010101111111",
  "00000000010011100110100000000",
  "10101010010000110100000010010",
  "01000000010110111100101001001",
  "00101110100101000100001110111",
  "00001000001100001100110010010",
  "01110011001100010101111001011",
  "00011000010111000010011001001",
  "11011110001000111010010111011",
  "01111001111111111111110101010",
  "11100111000100111111111001011",
  "01110001111000101010111001101",
  "10001010010111001100011010011",
  "01010001011110010110100111010",
  "10010010000010011101111110000",
  "00000000101101000001100010111",
  "11111110000010101011101011011",
  "10000010000111110110100011011",
  "10111010101100100100111110010",
  "10111010011001110100110010100",
  "10111010100011100000100111001",
  "10000010000000111101101000010",
  "11111110111110010111100110011",
];
const QR_AT = { x: 700, y: 300, module: 6 };

const paintPage = (words, code = false) => {
  const data = Buffer.alloc(WIDTH * HEIGHT * 3, 255);
  const fill = (x, y, width, height, value) => {
    for (let row = y; row < y + height; row += 1) {
      data.fill(value, (row * WIDTH + x) * 3, (row * WIDTH + x + width) * 3);
    }
  };
  for (const word of words) fill(word.x, word.y, word.width, word.height, GREY);
  if (code) {
    QR.forEach((bits, row) => {
      for (let column = 0; column < bits.length; column += 1) {
        const { x, y, module } = QR_AT;
        if (bits[column] === "1") fill(x + column * module, y + row * module, module, module, 0);
      }
    });
  }
  return { width: WIDTH, height: HEIGHT, data };
};
const encode = (page, format) => {
  const image = sharp(page.data, {
    raw: { width: page.width, height: page.height, channels: 3 },
  });
  return image[format](format === "png" ? {} : { quality: 95 }).toBuffer();
};

/** Of a word's pixels in a picture of any size, the share that is still its grey. */
const inkLeft = (raw, word) => {
  const scale = raw.info.width / WIDTH;
  let grey = 0;
  let total = 0;
  // The edge is left out: a picture drawn at another size blends it with the paper.
  for (
    let y = Math.ceil((word.y + 2) * scale);
    y < Math.floor((word.y + word.height - 2) * scale);
    y += 1
  ) {
    for (
      let x = Math.ceil((word.x + 2) * scale);
      x < Math.floor((word.x + word.width - 2) * scale);
      x += 1
    ) {
      if (x >= raw.info.width || y >= raw.info.height) continue;
      total += 1;
      const value = raw.data[(y * raw.info.width + x) * raw.info.channels];
      if (value > 100 && value < 160) grey += 1;
    }
  }
  return total === 0 ? 0 : grey / total;
};
const pixelsOf = (bytes) => sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });

const layoutPageFromRaw = (raw, pageNumber, state, unit = "pixel", widthPoints, heightPoints) => {
  const scale = raw.info.width / WIDTH;
  const visible = WORDS.filter((word) => inkLeft(raw, word) > 0.5);
  const words = [];
  const lines = [];
  const toUnitX = unit === "inch" ? widthPoints / 72 / raw.info.width : 1;
  const toUnitY = unit === "inch" ? heightPoints / 72 / raw.info.height : 1;
  for (const y of new Set(visible.map((word) => word.y))) {
    if (state.text !== "") state.text += "\n";
    const offset = state.text.length;
    const members = visible.filter((word) => word.y === y);
    members.forEach((word, index) => {
      if (index > 0) state.text += " ";
      const [left, top] = [word.x * scale * toUnitX, word.y * scale * toUnitY];
      const [right, bottom] = [
        (word.x + word.width) * scale * toUnitX,
        (word.y + word.height) * scale * toUnitY,
      ];
      words.push({
        text: word.text,
        polygon: [left, top, right, top, right, bottom, left, bottom],
        confidence: 0.99,
        offset: state.text.length,
        length: word.text.length,
      });
      state.text += word.text;
    });
    const [first, last] = [members[0], members.at(-1)];
    const [left, top] = [first.x * scale * toUnitX, first.y * scale * toUnitY];
    const [right, bottom] = [
      (last.x + last.width) * scale * toUnitX,
      (first.y + first.height) * scale * toUnitY,
    ];
    lines.push({
      polygon: [left, top, right, top, right, bottom, left, bottom],
      offset,
      length: state.text.length - offset,
    });
  }
  return {
    page: pageNumber,
    width: unit === "inch" ? widthPoints / 72 : raw.info.width,
    height: unit === "inch" ? heightPoints / 72 : raw.info.height,
    unit,
    angle: 0,
    words,
    lines,
  };
};

let pdfLibraryPromise;
const loadPdfLibrary = () => {
  pdfLibraryPromise ??= (async () => {
    const pdfjsPath = appRequire.resolve("pdfjs-dist/legacy/build/pdf.mjs");
    const root = NodePath.dirname(appRequire.resolve("pdfjs-dist/package.json"));
    appRequire.resolve("@napi-rs/canvas");
    const pdfjs = await import(NodeURL.pathToFileURL(pdfjsPath).href);
    return { pdfjs, root };
  })();
  return pdfLibraryPromise;
};

/** `POST /v1/ocr?layout=1`: accepts images (pixels) or multi-page PDFs (inches, like Azure Read). */
const readLayout = async (bytes) => {
  const state = { text: "" };
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    const { pdfjs, root } = await loadPdfLibrary();
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      standardFontDataUrl: `${root}/standard_fonts/`,
      cMapUrl: `${root}/cmaps/`,
      wasmUrl: `${root}/wasm/`,
      cMapPacked: true,
      useSystemFonts: false,
      enableXfa: false,
      verbosity: 0,
    });
    const doc = await task.promise;
    try {
      const factory = doc.canvasFactory;
      const pages = [];
      for (let index = 0; index < doc.numPages; index += 1) {
        const page = await doc.getPage(index + 1);
        try {
          // One pixel a point: the page as a PDF reader measures it, in inches below.
          const viewport = page.getViewport({ scale: 1 });
          const width = Math.max(1, Math.ceil(viewport.width));
          const height = Math.max(1, Math.ceil(viewport.height));
          const target = factory.create(width, height);
          try {
            await page.render({
              canvas: target.canvas,
              canvasContext: target.context,
              viewport,
              background: "#ffffff",
            }).promise;
            const { data } = target.context.getImageData(0, 0, width, height);
            const rgb = Buffer.alloc(width * height * 3);
            for (let p = 0; p < width * height; p += 1) {
              rgb[p * 3] = data[p * 4];
              rgb[p * 3 + 1] = data[p * 4 + 1];
              rgb[p * 3 + 2] = data[p * 4 + 2];
            }
            pages.push(
              layoutPageFromRaw(
                { data: rgb, info: { width, height, channels: 3 } },
                index + 1,
                state,
                "inch",
                viewport.width,
                viewport.height,
              ),
            );
          } finally {
            factory.destroy(target);
          }
        } finally {
          page.cleanup();
        }
      }
      return {
        text: state.text,
        pages: pages.length,
        layout: { pages, handwritten: [] },
      };
    } finally {
      await task.destroy();
    }
  }
  const raw = await pixelsOf(bytes);
  const page = layoutPageFromRaw(raw, 1, state, "pixel");
  return {
    text: state.text,
    pages: 1,
    layout: {
      pages: [page],
      handwritten: [],
    },
  };
};

/** `POST /v1/detect`: the made-up names, wherever they stand. */
const detect = (texts) => ({
  results: texts.map((text) => ({
    entities: NAMES.flatMap((name) => {
      const found = [];
      for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length)) {
        found.push({ start: at, end: at + name.length, kind: "PERSON" });
      }
      return found;
    }),
  })),
});

const bodyOf = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
};
const standIn = NodeHttp.createServer((request, response) => {
  void (async () => {
    const body = await bodyOf(request);
    const answer = request.url?.startsWith("/v1/ocr")
      ? await readLayout(body)
      : request.url?.startsWith("/v1/detect")
        ? detect(JSON.parse(body.toString("utf8")).texts)
        : undefined;
    response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer ?? {}));
  })().catch((error) => {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: String(error) } }));
  });
});

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/**
 * A ZIP archive of the named parts, and the parts of one. Written here because a packaged app
 * carries its ZIP library inside its own program, where a script cannot reach it.
 */
const zipOf = (parts) => {
  const files = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const packed = NodeZlib.deflateRawSync(raw);
    const path = Buffer.from(name, "utf8");
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    // Bit 11: the name is UTF-8.
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(NodeZlib.crc32(raw), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    files.push(header, path, packed);
    central.push(entry, path);
    offset += header.length + path.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
};
const partsOfZip = (bytes) => {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) throw new Error("not a ZIP archive");
  const parts = {};
  let at = bytes.readUInt32LE(end + 16);
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index += 1) {
    const method = bytes.readUInt16LE(at + 10);
    const packedLength = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const packed = bytes.subarray(data, data + packedLength);
    if (!name.endsWith("/")) parts[name] = method === 0 ? packed : NodeZlib.inflateRawSync(packed);
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return parts;
};
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const contentTypes = (overrides) =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
  `${overrides}</Types>`;
const SENTENCES = [`Dear ${NAME},`, `Call ${PHONE} after noon.`, `العميل ${ARABIC_NAME} في الرياض`];

const docx = (picture) =>
  zipOf({
    "[Content_Types].xml": contentTypes(
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    ),
    "_rels/.rels": `${XML}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml":
      `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      SENTENCES.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("") +
      "</w:body></w:document>",
    "word/media/image1.png": picture,
  });

const pptx = () =>
  zipOf({
    "[Content_Types].xml": contentTypes(""),
    "ppt/presentation.xml": `${XML}<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
    "ppt/slides/slide1.xml":
      `${XML}<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      "<p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/>" +
      SENTENCES.map((text) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r></a:p>`).join(
        "",
      ) +
      "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
  });

const xlsx = () => {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const cells = ["Client", NAME, "Phone", PHONE, "العميل", ARABIC_NAME];
  return zipOf({
    "[Content_Types].xml": contentTypes(""),
    "xl/workbook.xml": `${XML}<workbook xmlns="${main}" xmlns:r="${OFFICE}"><sheets><sheet name="Clients" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      `${XML}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${OFFICE}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml":
      `${XML}<worksheet xmlns="${main}"><sheetData>` +
      [0, 1, 2]
        .map(
          (row) =>
            `<row r="${row + 1}"><c r="A${row + 1}" t="s"><v>${row * 2}</v></c><c r="B${row + 1}" t="s"><v>${row * 2 + 1}</v></c></row>`,
        )
        .join("") +
      "</sheetData></worksheet>",
    "xl/sharedStrings.xml": `${XML}<sst xmlns="${main}">${cells.map((text) => `<si><t>${text}</t></si>`).join("")}</sst>`,
  });
};

/** A PDF written out object by object. `objects` are bodies; a Buffer is written as it is. */
const pdfOf = (objects) => {
  const chunks = [Buffer.from("%PDF-1.4\n%âãÏÓ\n", "latin1")];
  let length = chunks[0].length;
  const offsets = objects.map((object, index) => {
    const offset = length;
    for (const piece of [`${index + 1} 0 obj\n`, object, "\nendobj\n"]) {
      const bytes = typeof piece === "string" ? Buffer.from(piece, "latin1") : piece;
      chunks.push(bytes);
      length += bytes.length;
    }
    return offset;
  });
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) tail += `${String(offset).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  return Buffer.concat([...chunks, Buffer.from(tail, "latin1")]);
};
const stream = (dictionary, content) =>
  Buffer.concat([
    Buffer.from(`<< ${dictionary} /Length ${content.length} >>\nstream\n`, "latin1"),
    content,
    Buffer.from("\nendstream", "latin1"),
  ]);

/** Where the printed line of `textPdf` stands, in the page's own pixels. */
const PRINTED = { x: 60, y: 440, width: 700, height: 60 };
/**
 * A PDF of drawn shapes and printed text, one page. The text is in a font the file does not
 * carry: the library draws it from its own fonts folder, which is what failed on Windows.
 */
const textPdf = () => {
  const blocks = WORDS.map(
    (word) => `${word.x} ${HEIGHT - word.y - word.height} ${word.width} ${word.height} re f`,
  ).join("\n");
  const content = `0.5 g\n${blocks}\n0 g\nBT /F1 36 Tf ${PRINTED.x} ${HEIGHT - PRINTED.y - 45} Td (Printed in a standard font) Tj ET`;
  return pdfOf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    stream("", Buffer.from(content, "latin1")),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]);
};

/** A scanned PDF: each page is one picture and nothing else. */
const scannedPdf = (pages) => {
  const kids = pages.map((_, index) => `${3 + index * 3} 0 R`).join(" ");
  return pdfOf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    ...pages.flatMap((page, index) => {
      const id = 3 + index * 3;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
        stream("", Buffer.from(`q ${WIDTH} 0 0 ${HEIGHT} 0 0 cm /Im0 Do Q`, "latin1")),
        stream(
          `/Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
          NodeZlib.deflateSync(page.data),
        ),
      ];
    }),
  ]);
};

const freePort = () =>
  new Promise((resolve) => {
    const server = NodeNet.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const home = NodeFS.mkdtempSync(
  NodePath.join(NodeFS.realpathSync.native(NodeOS.tmpdir()), "doedesk-formats-"),
);
// The app's own settings never reach the server under test: only what is named here does.
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(?:T3CODE|DOEDESK)_/u.test(name)),
);
Object.assign(environment, {
  ELECTRON_RUN_AS_NODE: "1",
  T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
});
const serverArguments = (...rest) => [serverEntry, ...rest, "--base-dir", home];

let server;
const stop = async () => {
  standIn.close();
  if (server !== undefined && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
  }
  if (args.includes("--keep")) {
    console.log(`The server's home is kept: ${home}`);
    return;
  }
  try {
    // Windows lets go of a stopped program's files a moment after it stops.
    NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    console.error(`The server's home could not be removed (${error.code}): ${home}`);
  }
};

/** What the server said of its last refusal: every failure under the one the app shows. */
const lastRefusal = () => {
  try {
    const log = NodeFS.readFileSync(NodePath.join(home, "server.log"), "utf8");
    const at = log.lastIndexOf("de-identification request failed");
    if (at === -1) return "";
    const next = log.indexOf("\n[", at);
    const said = log.slice(at, next === -1 ? undefined : next).replace(/\s+/gu, " ");
    return `\n      ${said.slice(0, 900)}`;
  } catch {
    return "";
  }
};

class Failed extends Error {}
const check = (holds, message) => {
  if (!holds) throw new Failed(message);
};

const start = async () => {
  await new Promise((resolve) => standIn.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${standIn.address().port}`;
  const choice = { provider: "custom", settings: { endpoint }, secrets: {} };
  NodeFS.mkdirSync(NodePath.join(home, "userdata", "privacy"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(home, "userdata", "privacy", "config.json"),
    JSON.stringify({
      mode: "unconfigured",
      profileAnswered: true,
      providers: { detect: choice, ocr: choice },
    }),
  );
  const port = await freePort();
  const log = NodeFS.openSync(NodePath.join(home, "server.log"), "a");
  server = NodeChildProcess.spawn(
    process.execPath,
    serverArguments("serve", "--host", "127.0.0.1", "--port", String(port)),
    { env: environment, stdio: ["ignore", log, log], windowsHide: true },
  );
  // The server has its own handle: one left open here keeps Windows from removing the home.
  NodeFS.closeSync(log);
  const origin = `http://127.0.0.1:${port}`;
  for (let tries = 0; ; tries += 1) {
    if (server.exitCode !== null || tries > 240) {
      throw new Error(
        `The server did not start:\n${NodeFS.readFileSync(NodePath.join(home, "server.log"), "utf8").slice(-2000)}`,
      );
    }
    const answered = await fetch(`${origin}/.well-known/t3/environment`).then(
      (response) => response.ok,
      () => false,
    );
    if (answered) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const bearer = NodeChildProcess.execFileSync(
    process.execPath,
    serverArguments("auth", "session", "issue", "--token-only", "--label", "formats"),
    { env: environment, encoding: "utf8", windowsHide: true },
  ).trim();
  return { origin, bearer };
};

const run = async ({ origin, bearer }) => {
  const authorization = { authorization: `Bearer ${bearer}` };
  const api = `${origin}/api/privacy/deidentify`;
  const post = async (path, body) => {
    const response = await fetch(`${api}${path}`, {
      method: "POST",
      headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    check(response.ok, `${path} answered ${response.status}`);
    return response;
  };
  const answerOf = async (path, body) => {
    const answer = await (await post(path, body)).json();
    check(answer.ok === true, `${path} refused: ${answer.reason}${lastRefusal()}`);
    return answer;
  };
  /** A file's own bytes back from an answer, or the refusal it was. */
  const bytesOf = async (response, what) => {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (response.headers.get("content-type")?.includes("json")) {
      const answer = JSON.parse(bytes.toString("utf8"));
      check(answer.ok !== false, `${what} refused: ${answer.reason}${lastRefusal()}`);
    }
    return bytes;
  };
  const stage = async (name, bytes) => {
    const response = await fetch(`${api}/stage?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { ...authorization, "content-type": "application/octet-stream" },
      body: bytes,
    });
    check(response.ok, `/stage answered ${response.status}`);
    const answer = await response.json();
    check(answer.ok === true, `/stage refused: ${answer.reason}${lastRefusal()}`);
    return { kind: "staged", stagedId: answer.stagedId, name };
  };
  const picture = async (url) => {
    const response = await fetch(new URL(url, origin), { headers: authorization });
    check(response.ok, `a page's picture answered ${response.status}`);
    return bytesOf(response, "a page's picture");
  };
  const keep = (name, bytes) => {
    if (outFolder !== undefined) NodeFS.writeFileSync(NodePath.join(outFolder, name), bytes);
  };

  /** A picture that shows the words it should and none of the three it should not. */
  const expectPainted = async (bytes, what, words = WORDS) => {
    const raw = await pixelsOf(bytes);
    for (const word of words) {
      const share = inkLeft(raw, word);
      const hidden = HIDDEN.has(word.text);
      check(
        hidden ? share < 0.15 : share > 0.8,
        `${what}: "${word.text}" is ${hidden ? "still shown" : "not shown"} (${share.toFixed(2)})`,
      );
    }
  };
  const expectShown = async (bytes, what, words = WORDS) => {
    const raw = await pixelsOf(bytes);
    for (const word of words) {
      check(inkLeft(raw, word) > 0.8, `${what}: "${word.text}" is not drawn`);
    }
  };
  const expectWritten = (text, what) => {
    for (const value of [NAME, ARABIC_NAME, PHONE]) {
      check(!text.includes(value), `${what} still holds "${value}"`);
    }
  };

  /** Stages, searches, redacts the phone number and writes the copy. Returns what came of it. */
  const through = async (name, bytes, { values = [NAME, PHONE], file } = {}) => {
    const ref = file ?? (await stage(name, bytes));
    const inspection = await answerOf("/inspect", { file: ref });
    const found = inspection.layer.items.map((item) => item.preview);
    for (const value of values) {
      check(
        found.some((preview) => preview !== undefined && preview.replace(/\s+/gu, " ") === value),
        `"${value}" was not found (found: ${JSON.stringify(found)})`,
      );
    }
    const phone = inspection.layer.items.filter((item) => item.preview === PHONE);
    if (phone.length > 0) {
      const updated = await answerOf("/layer/update", {
        file: ref,
        changes: phone.map((item) => ({ type: "setItemAction", id: item.id, action: "redact" })),
      });
      check(
        updated.layer.items.filter((item) => item.action === "redact").length === phone.length,
        "the phone number was not set to be redacted",
      );
    }
    // The pages as the app draws them, after the change: asked for again.
    const drawn = await answerOf("/inspect", { file: ref });
    const pages = drawn.preview.type === "pages" ? drawn.preview.pages : [];
    const pictures = [];
    for (const page of pages) {
      const original = await picture(page.urls.original);
      const deidentified = await picture(page.urls.deidentified);
      keep(`${name}.page${page.index + 1}.original.png`, original);
      keep(`${name}.page${page.index + 1}.deidentified.png`, deidentified);
      pictures.push({ original, deidentified });
    }
    const copy = await bytesOf(await post("/export", { file: ref }), "/export");
    check(copy.length > 0, "the copy is empty");
    keep(`deidentified.${name}`, copy);
    return { ref, inspection: drawn, pictures, copy };
  };

  const rows = [];
  const row = async (name, kind, work) => {
    const started = Date.now();
    try {
      const said = await work();
      rows.push({ name, kind, ok: true, said, ms: Date.now() - started });
    } catch (error) {
      if (!(error instanceof Failed)) console.error(error);
      rows.push({ name, kind, ok: false, said: String(error.message), ms: Date.now() - started });
    }
  };

  const page = paintPage(WORDS, true);
  const png = await encode(page, "png");
  const letter = `${SENTENCES.join("\n")}\n`;

  for (const [name, text] of [
    ["letter.txt", letter],
    ["letter-crlf.txt", letter.replaceAll("\n", "\r\n")],
    ["رسالة.md", `# ${NAME}\n\n- ${SENTENCES[1]}\n- ${SENTENCES[2]}\n`],
  ]) {
    await row(name, "text", async () => {
      const { copy, inspection } = await through(name, Buffer.from(text, "utf8"), {
        values: [NAME, ARABIC_NAME, PHONE],
      });
      const written = copy.toString("utf8");
      expectWritten(written, "the copy");
      check(STAND_IN.test(written), "the copy holds no stand-in for the name");
      check(written.includes(REDACTED), "the copy does not mark the redacted number");
      check(
        written.split("\r\n").length === text.split("\r\n").length,
        "the copy's line endings are not the file's",
      );
      check(inspection.preview.type === "text", "the file is not shown as text");
      return "found, masked, redacted; line endings kept";
    });
  }

  await row("clients.csv", "spreadsheet", async () => {
    const csv = `Client,Phone\r\n${NAME},${PHONE}\r\n${ARABIC_NAME},none\r\n`;
    const { copy } = await through("clients.csv", Buffer.from(csv, "utf8"), {
      values: [NAME, ARABIC_NAME, PHONE],
    });
    const written = copy.toString("utf8");
    expectWritten(written, "the copy");
    check(written.split("\r\n").length === csv.split("\r\n").length, "rows were lost");
    return "found, masked, redacted; rows kept";
  });

  const office = [
    ["clients.xlsx", "spreadsheet", xlsx, "xl/sharedStrings.xml"],
    ["offer.docx", "document", () => docx(png), "word/document.xml"],
    ["deck.pptx", "presentation", pptx, "ppt/slides/slide1.xml"],
  ];
  for (const [name, kind, build, main] of office) {
    await row(name, kind, async () => {
      const { copy } = await through(name, build(), { values: [NAME, ARABIC_NAME, PHONE] });
      const parts = partsOfZip(copy);
      check(parts[main] !== undefined, `the copy has no ${main}`);
      for (const [part, content] of Object.entries(parts)) {
        if (/\.(?:xml|rels)$/u.test(part)) expectWritten(content.toString("utf8"), part);
      }
      // A workbook's copy may write a changed cell's text in the sheet itself.
      const written = Object.values(parts)
        .map((content) => content.toString("utf8"))
        .join("\n");
      check(STAND_IN.test(written), "the copy holds no stand-in for the name");
      check(written.includes(REDACTED), "the copy does not mark the redacted number");
      if (name !== "offer.docx") return "found, masked, redacted; opens as the same kind of file";
      await expectPainted(parts["word/media/image1.png"], "the picture in the copy");
      return "found, masked, redacted; its picture painted too";
    });
  }

  for (const [name, format] of [
    ["scan.png", "png"],
    ["scan.jpg", "jpeg"],
    ["scan.jpeg", "jpeg"],
    ["scan.webp", "webp"],
  ]) {
    await row(name, "picture", async () => {
      const { copy, inspection, pictures } = await through(name, await encode(page, format));
      check(
        inspection.layer.items.some((item) => item.origin === "code"),
        "the QR code was not found: the code reader did not run",
      );
      check((await sharp(copy).metadata()).format === format, `the copy is not a ${format}`);
      await expectPainted(copy, "the copy");
      check(pictures.length === 1, "the picture is not shown as one page");
      await expectShown(pictures[0].original, "the picture as it is");
      await expectPainted(pictures[0].deidentified, "the picture as it will be sent");
      return "read, code found, painted; stays the same kind of picture";
    });
  }

  /** A PDF's copy, opened again by the server: what it shows is what the copy holds. */
  const reopened = async (name, copy, pageCount) => {
    check(copy.subarray(0, 5).toString("latin1") === "%PDF-", "the copy is not a PDF");
    const again = await answerOf("/inspect", { file: await stage(`copy-of-${name}`, copy) });
    check(again.preview.type === "pages", "the copy is not shown as pages");
    check(
      again.preview.pages.length === pageCount,
      `the copy has ${again.preview.pages.length} pages, not ${pageCount}`,
    );
    return Promise.all(again.preview.pages.map((each) => picture(each.urls.original)));
  };

  await row("printed.pdf", "PDF, text", async () => {
    const { copy, pictures } = await through("printed.pdf", textPdf());
    check(pictures.length === 1, `the PDF is shown as ${pictures.length} pages, not 1`);
    await expectShown(pictures[0].original, "the page as it is");
    // The printed line, in a font the library reads from its own folder.
    const raw = await pixelsOf(pictures[0].original);
    const scale = raw.info.width / WIDTH;
    let ink = 0;
    for (let y = Math.floor(PRINTED.y * scale); y < (PRINTED.y + PRINTED.height) * scale; y += 1) {
      for (let x = Math.floor(PRINTED.x * scale); x < (PRINTED.x + PRINTED.width) * scale; x += 1) {
        if (raw.data[(y * raw.info.width + x) * raw.info.channels] < 100) ink += 1;
      }
    }
    check(ink > 500, `the printed text was not drawn (${ink} dark pixels): its font did not load`);
    await expectPainted(pictures[0].deidentified, "the page as it will be sent");
    const [written] = await reopened("printed.pdf", copy, 1);
    await expectPainted(written, "the copy's page");
    return "drawn with its font, read, painted; the copy opens";
  });

  await row("scanned-2-pages.pdf", "PDF, scanned", async () => {
    const [first, second] = [
      WORDS.filter((word) => word.y === 80),
      WORDS.filter((word) => word.y === 140),
    ];
    const { copy, pictures } = await through(
      "scanned-2-pages.pdf",
      scannedPdf([paintPage(first), paintPage(second, true)]),
    );
    check(pictures.length === 2, `the PDF is shown as ${pictures.length} pages, not 2`);
    await expectPainted(pictures[0].deidentified, "page 1 as it will be sent", first);
    await expectPainted(pictures[1].deidentified, "page 2 as it will be sent", second);
    const written = await reopened("scanned-2-pages.pdf", copy, 2);
    await expectPainted(written[0], "the copy's page 1", first);
    await expectPainted(written[1], "the copy's page 2", second);
    return "both pages read and painted; the copy opens";
  });

  // A file in a folder of the person's, under a name and a path the system writes its own way.
  await row("ملفات العميل/عقد سامي.pdf", "PDF in a project folder", async () => {
    const workspace = NodePath.join(home, "مجلد العمل");
    const relative = "ملفات العميل/عقد سامي.pdf";
    NodeFS.mkdirSync(NodePath.join(workspace, "ملفات العميل"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(workspace, relative), textPdf());
    const projectId = NodeCrypto.randomUUID();
    const created = await fetch(`${origin}/api/projects/mutate`, {
      method: "POST",
      headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify({
        type: "project.create",
        commandId: NodeCrypto.randomUUID(),
        projectId,
        title: "formats",
        workspaceRoot: workspace,
      }),
    });
    check(created.ok, `the project was not made: ${created.status} ${await created.text()}`);
    const listing = await fetch(`${api}/workspace?projectId=${projectId}`, {
      headers: authorization,
    }).then((response) => response.json());
    check(listing.ok === true, `the folder was not listed: ${listing.reason}`);
    check(
      JSON.stringify(listing).includes("عقد سامي.pdf"),
      "the folder's listing does not name the file",
    );
    const { pictures } = await through("عقد سامي.pdf", undefined, {
      file: { kind: "workspace", projectId, path: relative },
    });
    await expectPainted(pictures[0].deidentified, "the page as it will be sent");
    return "listed, read from the folder, painted";
  });

  for (const name of samplesFolder === undefined
    ? []
    : NodeFS.readdirSync(samplesFolder).toSorted()) {
    const path = NodePath.join(samplesFolder, name);
    if (!NodeFS.statSync(path).isFile()) continue;
    await row(name, "your file", async () => {
      const { inspection, pictures } = await through(name, NodeFS.readFileSync(path), {
        values: [],
      });
      for (const [index, each] of pictures.entries()) {
        const { width, height } = await sharp(each.original).metadata();
        check(width > 0 && height > 0, `page ${index + 1} was not drawn`);
      }
      const { items, warnings = [] } = inspection.layer;
      return `opened (${inspection.layer.family}), ${pictures.length} pages drawn, ${items.length} found, copy written${warnings.length === 0 ? "" : `; warnings: ${warnings.join("; ")}`}`;
    });
  }
  return rows;
};

let rows = [];
let failure;
try {
  rows = await run(await start());
} catch (error) {
  failure = error;
} finally {
  await stop();
}

const runtime =
  process.versions.electron === undefined
    ? `Node ${process.versions.node}`
    : `Electron ${process.versions.electron} (Node ${process.versions.node})`;
// oxlint-disable-next-line t3code/no-global-process-runtime -- A standalone script that reports the computer it ran on.
console.log(`\n${NodeOS.platform()} ${NodeOS.release()} ${NodeOS.arch()}, ${runtime}`);
console.log(`server: ${serverEntry}\n`);
const widest = Math.max(...rows.map((each) => each.name.length), 4);
for (const each of rows) {
  console.log(
    `${each.ok ? "PASS" : "FAIL"}  ${each.name.padEnd(widest)}  ${each.kind.padEnd(24)}  ${each.said}  [${each.ms} ms]`,
  );
}
if (failure !== undefined) console.error(failure);
const failed = rows.filter((each) => !each.ok).length;
console.log(
  failure === undefined && failed === 0 && rows.length > 0
    ? `\nEvery one of the ${rows.length} files passed.`
    : `\n${failed} of ${rows.length} files failed.`,
);
process.exit(failure === undefined && failed === 0 && rows.length > 0 ? 0 : 1);
