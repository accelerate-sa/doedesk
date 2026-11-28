import JSZip from "jszip";
import sharp from "sharp";

/**
 * Whole Office files built from made-up values, laid out the way real ones are: a contract on
 * letterhead, a board deck, a payroll workbook. Tests read them, and anything that needs a
 * document to show (a demo, a film) can write them to disk. Every person and company is
 * invented; national IDs and IBANs fail their checksums.
 */

export const FIXTURE_PEOPLE = {
  company: "Najd Harbor Logistics Co.",
  signer: "Huda Al-Qahtani",
  contractor: "Tariq Bensalem",
  analyst: "Mariam Haddad",
  email: "huda.alqahtani@najdharbor.example.com",
  nationalId: "1098765432",
  iban: "SA0080000000608010167519",
  secondIban: "SA0045000000123456789012",
  phone: "0551234567",
  companyArabic: "شركة ميناء نجد للخدمات اللوجستية",
  signerArabic: "هدى القحطاني",
  contractorArabic: "طارق بن سالم",
} as const;

/** The companies a detector is told of, where a test wants them found as it finds people. */
export const FIXTURE_COMPANIES: ReadonlyArray<string> = [
  FIXTURE_PEOPLE.company,
  FIXTURE_PEOPLE.companyArabic,
];

/** The names a detector is told of, for a test or a demo that wants them found. */
export const FIXTURE_NAMES: ReadonlyArray<string> = [
  FIXTURE_PEOPLE.signer,
  FIXTURE_PEOPLE.contractor,
  FIXTURE_PEOPLE.analyst,
  FIXTURE_PEOPLE.signerArabic,
  FIXTURE_PEOPLE.contractorArabic,
];

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const zipOf = async (parts: Readonly<Record<string, string | Buffer>>): Promise<Buffer> => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(parts)) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer" });
};

const relations = (entries: ReadonlyArray<readonly [id: string, type: string, target: string]>) =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;

const contentTypes = (overrides: Readonly<Record<string, string>>) =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
  Object.entries(overrides)
    .map(([part, type]) => `<Override PartName="/${part}" ContentType="${type}"/>`)
    .join("") +
  "</Types>";

const CORE =
  `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
  `xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fixture</dc:title><dc:creator>${FIXTURE_PEOPLE.signer}</dc:creator>` +
  `<cp:lastModifiedBy>${FIXTURE_PEOPLE.analyst}</cp:lastModifiedBy></cp:coreProperties>`;

/** What an Office program writes of where a file was made: the company, and whose it is. */
const APP =
  `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
  `<Application>Microsoft Office</Application><Manager>${FIXTURE_PEOPLE.signer}</Manager><Company>${FIXTURE_PEOPLE.company}</Company></Properties>`;

const pngOf = (svg: string): Promise<Buffer> => sharp(Buffer.from(svg)).png().toBuffer();

/** The company's mark: an anchor of plain shapes, so no font is needed to draw it. */
export const logoPng = (): Promise<Buffer> =>
  pngOf(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">' +
      '<rect width="240" height="240" rx="36" fill="#1f3864"/>' +
      '<circle cx="120" cy="62" r="20" fill="none" stroke="#f2b233" stroke-width="12"/>' +
      '<rect x="114" y="80" width="12" height="110" fill="#f2b233"/>' +
      '<rect x="84" y="104" width="72" height="12" fill="#f2b233"/>' +
      '<path d="M52 150 C52 196 188 196 188 150" fill="none" stroke="#f2b233" stroke-width="12"/></svg>',
  );

/** A signature: one pen stroke. */
export const signaturePng = (): Promise<Buffer> =>
  pngOf(
    '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="120" viewBox="0 0 360 120">' +
      '<rect width="360" height="120" fill="#ffffff"/>' +
      '<path d="M20 86 C60 10 80 110 118 52 S170 18 190 70 S250 96 262 44 S310 30 340 78" fill="none" stroke="#1b2a4a" stroke-width="5" stroke-linecap="round"/></svg>',
  );

/** A photograph's stand-in: a quay under a sky, in flat colour. */
export const photoPng = (): Promise<Buffer> =>
  pngOf(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">' +
      '<rect width="640" height="400" fill="#cfe3f5"/><rect y="250" width="640" height="150" fill="#2f6f9f"/>' +
      '<rect x="60" y="150" width="120" height="100" fill="#c0504d"/><rect x="190" y="110" width="120" height="140" fill="#f2b233"/>' +
      '<rect x="320" y="170" width="120" height="80" fill="#4f8a5b"/><rect x="470" y="60" width="18" height="190" fill="#44546a"/>' +
      '<rect x="380" y="60" width="200" height="14" fill="#44546a"/><circle cx="560" cy="60" r="34" fill="#fff4c2"/></svg>',
  );

const columnName = (index: number): string => String.fromCharCode(65 + index);

/** A plain workbook of one sheet: what a chart keeps of the cells it was drawn from. */
const plainWorkbook = (
  sheet: string,
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): Promise<Buffer> => {
  const strings: Array<string> = [];
  const shared = (text: string): number => {
    const index = strings.indexOf(text);
    return index === -1 ? strings.push(text) - 1 : index;
  };
  const cells = rows
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row
          .map((entry, c) =>
            typeof entry === "number"
              ? `<c r="${columnName(c)}${r + 1}"><v>${entry}</v></c>`
              : entry === ""
                ? ""
                : `<c r="${columnName(c)}${r + 1}" t="s"><v>${shared(entry)}</v></c>`,
          )
          .join("")}</row>`,
    )
    .join("");
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  return zipOf({
    "[Content_Types].xml": contentTypes({
      "xl/workbook.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
      "xl/worksheets/sheet1.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
      "xl/sharedStrings.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
    }),
    "_rels/.rels": relations([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "docProps/core.xml": CORE,
    "xl/workbook.xml": `${XML}<workbook xmlns="${main}" xmlns:r="${REL}"><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relations([
      ["rId1", "worksheet", "worksheets/sheet1.xml"],
      ["rId2", "sharedStrings", "sharedStrings.xml"],
    ]),
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${main}"><sheetData>${cells}</sheetData></worksheet>`,
    "xl/sharedStrings.xml": `${XML}<sst xmlns="${main}">${strings.map((text) => `<si><t>${escape(text)}</t></si>`).join("")}</sst>`,
  });
};

interface ChartSpec {
  readonly kind?: "bar" | "line" | "pie" | "doughnut";
  readonly title: string;
  readonly categoryTitle?: string;
  readonly valueTitle?: string;
  readonly categories: ReadonlyArray<string>;
  readonly series: ReadonlyArray<{
    readonly name: string;
    readonly values: ReadonlyArray<number>;
    /** `RRGGBB`. The theme's colours where it is left out. */
    readonly color?: string;
  }>;
  /** Categories from the far edge, as a chart of a right-to-left document has them. */
  readonly reversed?: boolean;
  readonly horizontal?: boolean;
  readonly stacked?: boolean;
  /** The sheet of the workbook the chart was drawn from. */
  readonly sheet?: string;
}

const C =
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"`;

const chartText = (text: string): string =>
  `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${escape(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;

/** A chart as Office writes one: what it shows kept beside the cells it points at. */
const chartXml = (spec: ChartSpec): string => {
  const sheet = spec.sheet ?? "Sheet1";
  const rows = spec.categories.length;
  const kind = spec.kind ?? "bar";
  const cached = (formula: string, values: ReadonlyArray<string | number>, text: boolean) =>
    `<c:${text ? "str" : "num"}Ref><c:f>${sheet}!${formula}</c:f><c:${text ? "str" : "num"}Cache>${text ? "" : "<c:formatCode>General</c:formatCode>"}<c:ptCount val="${values.length}"/>` +
    values
      .map((value, index) => `<c:pt idx="${index}"><c:v>${escape(String(value))}</c:v></c:pt>`)
      .join("") +
    `</c:${text ? "str" : "num"}Cache></c:${text ? "str" : "num"}Ref>`;
  const series = spec.series
    .map((entry, index) => {
      const column = columnName(index + 1);
      const fill =
        entry.color === undefined
          ? ""
          : kind === "line"
            ? `<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="${entry.color}"/></a:solidFill></a:ln></c:spPr>`
            : `<c:spPr><a:solidFill><a:srgbClr val="${entry.color}"/></a:solidFill></c:spPr>`;
      return (
        `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx>${cached(`$${column}$1`, [entry.name], true)}</c:tx>${fill}` +
        '<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/></c:dLbls>' +
        `<c:cat>${cached(`$A$2:$A$${rows + 1}`, spec.categories, true)}</c:cat>` +
        `<c:val>${cached(`$${column}$2:$${column}$${rows + 1}`, entry.values, false)}</c:val></c:ser>`
      );
    })
    .join("");
  const round = kind === "pie" || kind === "doughnut";
  const plot = round
    ? `<c:${kind}Chart><c:varyColors val="1"/>${series}${kind === "doughnut" ? '<c:holeSize val="55"/>' : ""}</c:${kind}Chart>`
    : `<c:${kind}Chart>${kind === "bar" ? `<c:barDir val="${spec.horizontal === true ? "bar" : "col"}"/>` : ""}<c:grouping val="${spec.stacked === true ? "stacked" : kind === "bar" ? "clustered" : "standard"}"/><c:varyColors val="0"/>${series}<c:axId val="1"/><c:axId val="2"/></c:${kind}Chart>` +
      `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="${spec.reversed === true ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${spec.categoryTitle === undefined ? "" : chartText(spec.categoryTitle)}<c:crossAx val="2"/></c:catAx>` +
      `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${spec.reversed === true ? "r" : "l"}"/>${spec.valueTitle === undefined ? "" : chartText(spec.valueTitle)}<c:crossAx val="1"/></c:valAx>`;
  return (
    `${XML}<c:chartSpace ${C}><c:chart>${chartText(spec.title)}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}</c:plotArea>` +
    '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>'
  );
};

/** The workbook a chart was drawn from: a row of series names over a row for each category. */
const chartWorkbook = (spec: ChartSpec): Promise<Buffer> =>
  plainWorkbook(spec.sheet ?? "Sheet1", [
    ["", ...spec.series.map((entry) => entry.name)],
    ...spec.categories.map((category, row) => [
      category,
      ...spec.series.map((entry) => entry.values[row] ?? 0),
    ]),
  ]);

/** A chart's parts under a folder (`ppt`, `word`, `xl`), numbered. */
const chartParts = async (
  folder: string,
  number: number,
  spec: ChartSpec,
): Promise<Readonly<Record<string, string | Buffer>>> => ({
  [`${folder}/charts/chart${number}.xml`]: chartXml(spec),
  [`${folder}/charts/_rels/chart${number}.xml.rels`]: relations([
    ["rId1", "package", `../embeddings/Microsoft_Excel_Sheet${number}.xlsx`],
  ]),
  [`${folder}/embeddings/Microsoft_Excel_Sheet${number}.xlsx`]: await chartWorkbook(spec),
});

const DGM =
  'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram"';

/**
 * A diagram of boxes in a row, each a name over what the person does: its data, and the shapes
 * the file keeps of how it was last drawn. `drawingId` is what the holder knows the drawing by.
 */
const diagramParts = (
  folder: string,
  boxes: ReadonlyArray<readonly [name: string, role: string]>,
  size: { readonly width: number; readonly height: number },
  drawingId: string,
): Readonly<Record<string, string>> => {
  const gap = 228600;
  const width = Math.floor((size.width - gap * (boxes.length - 1)) / boxes.length);
  return {
    [`${folder}/diagrams/data1.xml`]:
      `${XML}<dgm:dataModel ${DGM}><dgm:ptLst>` +
      boxes
        .map(
          ([name, role], index) =>
            `<dgm:pt modelId="${index + 1}"><dgm:prSet phldrT="[Text]"/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${escape(name)}</a:t></a:r></a:p><a:p><a:r><a:rPr lang="en-US"/><a:t>${escape(role)}</a:t></a:r></a:p></dgm:t></dgm:pt>`,
        )
        .join("") +
      `</dgm:ptLst><dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt relId="${drawingId}" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>`,
    [`${folder}/diagrams/drawing1.xml`]:
      `${XML}<dsp:drawing ${DGM}><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>` +
      boxes
        .map(
          ([name, role], index) =>
            `<dsp:sp modelId="${index + 1}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr>` +
            `<dsp:spPr><a:xfrm><a:off x="${index * (width + gap)}" y="0"/><a:ext cx="${width}" cy="${size.height}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent${index === 1 ? 5 : 1}"/></a:solidFill></dsp:spPr>` +
            '<dsp:style><a:lnRef idx="0"><a:schemeClr val="lt1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style>' +
            `<dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="2000" b="1"/><a:t>${escape(name)}</a:t></a:r></a:p><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="1400"/><a:t>${escape(role)}</a:t></a:r></a:p></dsp:txBody>` +
            `<dsp:txXfrm><a:off x="${index * (width + gap)}" y="0"/><a:ext cx="${width}" cy="${size.height}"/></dsp:txXfrm></dsp:sp>`,
        )
        .join("") +
      "</dsp:spTree></dsp:drawing>",
  };
};

const diagramFrame = (data: string): string =>
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="${data}" r:lo="rId90" r:qs="rId91" r:cs="rId92"/></a:graphicData></a:graphic>`;

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  `xmlns:r="${REL}" ` +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml"';

const escape = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A run of a Word paragraph. `props` is the inner XML of its `w:rPr`. */
const run = (text: string, props = ""): string =>
  `<w:r>${props === "" ? "" : `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;

const para = (inner: string, props = ""): string =>
  `<w:p>${props === "" ? "" : `<w:pPr>${props}</w:pPr>`}${inner}</w:p>`;

const EMU_PER_POINT = 12700;

const inlinePicture = (relation: string, width: number, height: number): string =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="${width * EMU_PER_POINT}" cy="${height * EMU_PER_POINT}"/>` +
  '<wp:docPr id="1" name="Picture"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  `<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relation}"/>` +
  `<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width * EMU_PER_POINT}" cy="${height * EMU_PER_POINT}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

const cell = (
  inner: string,
  options: { width: number; span?: number; merge?: "restart" | "continue"; fill?: string } = {
    width: 2000,
  },
): string =>
  `<w:tc><w:tcPr><w:tcW w:w="${options.width}" w:type="dxa"/>` +
  (options.span === undefined ? "" : `<w:gridSpan w:val="${options.span}"/>`) +
  (options.merge === undefined
    ? ""
    : options.merge === "restart"
      ? '<w:vMerge w:val="restart"/>'
      : "<w:vMerge/>") +
  (options.fill === undefined
    ? ""
    : `<w:shd w:val="clear" w:color="auto" w:fill="${options.fill}"/>`) +
  `</w:tcPr>${inner}</w:tc>`;

const WORD_THEME =
  `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Harbor"><a:themeElements>` +
  '<a:clrScheme name="Harbor"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
  '<a:dk2><a:srgbClr val="1F3864"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="1F3864"/></a:accent1>' +
  '<a:accent2><a:srgbClr val="F2B233"/></a:accent2><a:accent3><a:srgbClr val="4F8A5B"/></a:accent3><a:accent4><a:srgbClr val="C0504D"/></a:accent4>' +
  '<a:accent5><a:srgbClr val="2F6F9F"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink>' +
  '<a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>' +
  '<a:fontScheme name="Harbor"><a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Arab" typeface="Times New Roman"/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Arab" typeface="Arial"/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Office"><a:fillStyleLst/><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme></a:themeElements></a:theme>';

const WORD_STYLES =
  `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:cstheme="minorBidi"/>` +
  '<w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="120" w:after="240"/><w:jc w:val="center"/></w:pPr>' +
  '<w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi" w:cstheme="majorBidi"/><w:b/><w:bCs/><w:color w:val="1F3864" w:themeColor="accent1"/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/></w:pPr>' +
  '<w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi" w:cstheme="majorBidi"/><w:b/><w:bCs/><w:color w:val="1F3864"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4513"/><w:tab w:val="right" w:pos="9026"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="center" w:pos="4513"/><w:tab w:val="right" w:pos="9026"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
  '<w:rPr><w:color w:val="595959"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/><w:bCs/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>' +
  '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
  '<w:style w:type="table" w:styleId="Schedule"><w:name w:val="Schedule"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>' +
  '<w:top w:val="single" w:sz="4" w:color="8EA9DB"/><w:left w:val="single" w:sz="4" w:color="8EA9DB"/><w:bottom w:val="single" w:sz="4" w:color="8EA9DB"/><w:right w:val="single" w:sz="4" w:color="8EA9DB"/>' +
  '<w:insideH w:val="single" w:sz="4" w:color="8EA9DB"/><w:insideV w:val="single" w:sz="4" w:color="8EA9DB"/></w:tblBorders>' +
  '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:bCs/><w:color w:val="FFFFFF"/></w:rPr><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1F3864"/></w:tcPr></w:tblStylePr>' +
  '<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/></w:tcPr></w:tblStylePr></w:style></w:styles>';

const WORD_NUMBERING =
  `${XML}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">` +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
  '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%2)"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>';

const numbered = (level: number, list = 1): string =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>`;

const A4 =
  '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1701" w:right="1440" w:bottom="1440" w:left="1440" w:header="567" w:footer="567" w:gutter="0"/>';

const docxPackage = async (parts: {
  body: string;
  header: string;
  footer: string;
  footnotes?: string;
  comments?: string;
  media: Readonly<Record<string, Buffer>>;
}): Promise<Buffer> =>
  zipOf({
    "[Content_Types].xml": contentTypes({
      "word/document.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
      "word/styles.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
      "word/numbering.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
      "word/header1.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
      "word/footer1.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml",
      "word/footnotes.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml",
      "word/comments.xml":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
      "word/theme/theme1.xml": "application/vnd.openxmlformats-officedocument.theme+xml",
    }),
    "_rels/.rels": relations([["rId1", "officeDocument", "word/document.xml"]]),
    "docProps/core.xml": CORE,
    "word/document.xml": `${XML}<w:document ${W}><w:body>${parts.body}<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:footerReference w:type="default" r:id="rId2"/>${A4}</w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": relations([
      ["rId1", "header", "header1.xml"],
      ["rId2", "footer", "footer1.xml"],
      ["rId3", "styles", "styles.xml"],
      ["rId4", "numbering", "numbering.xml"],
      ["rId5", "footnotes", "footnotes.xml"],
      ["rId6", "comments", "comments.xml"],
      ["rId7", "theme", "theme/theme1.xml"],
      ["rId8", "image", "media/signature.png"],
    ]),
    "word/_rels/header1.xml.rels": relations([["rId1", "image", "media/logo.png"]]),
    "word/styles.xml": WORD_STYLES,
    "word/numbering.xml": WORD_NUMBERING,
    "word/theme/theme1.xml": WORD_THEME,
    "word/header1.xml": `${XML}<w:hdr ${W}>${parts.header}</w:hdr>`,
    "word/footer1.xml": `${XML}<w:ftr ${W}>${parts.footer}</w:ftr>`,
    "word/footnotes.xml": `${XML}<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>${parts.footnotes ?? ""}</w:footnotes>`,
    "word/comments.xml": `${XML}<w:comments ${W}>${parts.comments ?? ""}</w:comments>`,
    ...Object.fromEntries(
      Object.entries(parts.media).map(([name, bytes]) => [`word/media/${name}`, bytes]),
    ),
  });

const RULE = '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="1F3864"/></w:pBdr>';

/**
 * A two-page service agreement on a company's letterhead: a logo and a rule in the header, a
 * footer with the company's registration and the page number, numbered clauses, a payment
 * schedule with a shaded header row and merged cells, a footnote, a comment, a tracked deletion,
 * a text box, and a signature picture after a page break.
 */
export const contractDocx = async (): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const bold = "<w:b/><w:bCs/>";
  const header =
    para(
      inlinePicture("rId1", 34, 34) +
        run(`  ${people.company}`, `${bold}<w:color w:val="1F3864"/><w:sz w:val="28"/>`) +
        "<w:r><w:tab/></w:r><w:r><w:tab/></w:r>" +
        run("Agreement NHL-2026-0418", '<w:color w:val="595959"/><w:sz w:val="18"/>'),
      `<w:pStyle w:val="Header"/>${RULE}`,
    ) + para("", '<w:pStyle w:val="Header"/>');
  const footer = para(
    run(`${people.company} · King Fahd Road, Riyadh · ${people.email}`) +
      "<w:r><w:tab/></w:r><w:r><w:tab/></w:r>" +
      run("Page ") +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      run("1") +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
    '<w:pStyle w:val="Footer"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="A6A6A6"/></w:pBdr>',
  );
  const widths = [3200, 1900, 3926] as const;
  const schedule =
    '<w:tbl><w:tblPr><w:tblStyle w:val="Schedule"/><w:tblW w:w="9026" w:type="dxa"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>' +
    `<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>` +
    [
      ["Milestone", "Amount (SAR)", "Paid to"],
      ["Signing of this Agreement", "45,000.00", `${people.contractor}, IBAN ${people.iban}`],
      ["Delivery of the route study", "60,000.00", ""],
      ["Final acceptance", "30,000.00", `${people.analyst}, IBAN ${people.secondIban}`],
    ]
      .map(
        (row, index) =>
          `<w:tr>${row
            .map((text, column) =>
              cell(
                para(text === "" ? "" : run(text), column === 1 ? '<w:jc w:val="right"/>' : ""),
                {
                  width: widths[column] as number,
                  // One payee for the first two milestones: their cells are merged down.
                  ...(column === 2 && index === 1 ? { merge: "restart" as const } : {}),
                  ...(column === 2 && index === 2 ? { merge: "continue" as const } : {}),
                },
              ),
            )
            .join("")}</w:tr>`,
      )
      .join("") +
    `<w:tr>${cell(para(run("Total", bold)), { width: widths[0] })}${cell(para(run("135,000.00", bold), '<w:jc w:val="right"/>'), { width: widths[1] })}${cell(para(run("Payable within 30 days of each invoice")), { width: widths[2] })}</w:tr>` +
    `<w:tr>${cell(para(run("All amounts exclude VAT. Queries to ") + run(people.email), '<w:jc w:val="center"/>'), { width: 9026, span: 3, fill: "F2F2F2" })}</w:tr>` +
    "</w:tbl>";
  const textBox =
    '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:extent cx="2286000" cy="457200"/><wp:docPr id="7" name="Text Box"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="BF9000"/></a:solidFill></a:ln></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${para(run(`Confidential: prepared for ${people.contractor} only`, bold), '<w:jc w:val="center"/><w:spacing w:after="0"/>')}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shape style="width:180pt;height:36pt"><v:textbox><w:txbxContent>${para(run(`Confidential: prepared for ${people.contractor} only`))}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const signatures =
    '<w:tbl><w:tblPr><w:tblW w:w="9026" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4513"/><w:gridCol w:w="4513"/></w:tblGrid>' +
    `<w:tr>${cell(para(run("For the Company", bold)) + para(inlinePicture("rId8", 150, 50)) + para(run(people.signer)) + para(run("Chief Financial Officer")), { width: 4513 })}` +
    `${cell(para(run("The Contractor", bold)) + para("") + para(run(people.contractor)) + para(run(`Mobile ${people.phone}`)), { width: 4513 })}</w:tr></w:tbl>`;
  const body =
    para(run("SERVICE AGREEMENT"), '<w:pStyle w:val="Title"/>') +
    para(
      run("This Agreement is made on 14 March 2026 between ") +
        run(people.company, bold) +
        run(" (“the Company”), represented by Ms. ") +
        run(people.signer, bold) +
        run(", and Mr. ") +
        run(people.contractor, bold) +
        run(`, national ID ${people.nationalId}`) +
        '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>' +
        run(", of 12 Palm Street, Riyadh (“the Contractor”)."),
      '<w:jc w:val="both"/>',
    ) +
    para(run("Scope of services"), '<w:pStyle w:val="Heading1"/>') +
    para(
      run(
        "The Contractor will survey the Company’s coastal routes and deliver a written route study.",
      ),
      numbered(0),
    ) +
    para(run("The study covers the ports of Jubail and Yanbu."), numbered(1)) +
    para(
      run("Fieldwork is reported weekly to ") +
        run(people.analyst) +
        run(".") +
        '<w:r><w:commentReference w:id="0"/></w:r>',
      numbered(1),
    ) +
    para(
      run("The Contractor keeps the Company’s records confidential for five years."),
      numbered(0),
    ) +
    para(run("Fees and payment"), '<w:pStyle w:val="Heading1"/>') +
    para(
      run("The Company pays the fees below by bank transfer. ") +
        `<w:del w:id="9" w:author="Reviewer" w:date="2026-03-10T09:00:00Z"><w:r><w:delText xml:space="preserve">Payments were to go to ${people.analyst}. </w:delText></w:r></w:del>` +
        run("Late payment carries no interest.", "<w:i/><w:iCs/>"),
    ) +
    schedule +
    para("", '<w:spacing w:after="0"/>') +
    para(run("The Contractor provides:"), "") +
    para(run("a tax registration certificate;"), numbered(0, 2)) +
    para(run("proof of professional insurance."), numbered(0, 2)) +
    para(textBox) +
    para('<w:r><w:br w:type="page"/></w:r>' + run("Signatures"), '<w:pStyle w:val="Heading1"/>') +
    para(run("Signed in Riyadh in two originals, one for each party.")) +
    signatures;
  return docxPackage({
    body,
    header,
    footer,
    footnotes: `<w:footnote w:id="1">${para('<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>' + run(` As shown on the national ID that ${people.contractor} presented at signing.`), '<w:pStyle w:val="FootnoteText"/>')}</w:footnote>`,
    comments: `<w:comment w:id="0" w:author="Reviewer" w:initials="R">${para(run(`Ask ${people.signer} whether weekly is enough: ${people.email}`))}</w:comment>`,
    media: { "logo.png": await logoPng(), "signature.png": await signaturePng() },
  });
};

/** The same agreement's first page in Arabic: right-to-left paragraphs and a mirrored table. */
export const arabicContractDocx = async (): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const rtl = "<w:rtl/>";
  const bold = "<w:b/><w:bCs/><w:rtl/>";
  const bidi = "<w:bidi/>";
  const header = para(
    inlinePicture("rId1", 34, 34) +
      run(
        `  ${people.companyArabic}`,
        `${bold}<w:color w:val="1F3864"/><w:sz w:val="28"/><w:szCs w:val="28"/>`,
      ),
    `<w:pStyle w:val="Header"/>${bidi}${RULE}`,
  );
  const footer = para(
    run(`${people.companyArabic} · طريق الملك فهد، الرياض · ${people.email}`, rtl),
    `<w:pStyle w:val="Footer"/>${bidi}<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="A6A6A6"/></w:pBdr>`,
  );
  const widths = [3200, 1900, 3926] as const;
  const schedule =
    '<w:tbl><w:tblPr><w:tblStyle w:val="Schedule"/><w:bidiVisual/><w:tblW w:w="9026" w:type="dxa"/><w:tblLook w:val="04A0" w:firstRow="1" w:noHBand="0"/></w:tblPr>' +
    `<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>` +
    [
      ["المرحلة", "المبلغ (ريال)", "يُدفع إلى"],
      ["توقيع هذا العقد", "45,000.00", `${people.contractorArabic}، آيبان ${people.iban}`],
      ["تسليم دراسة المسارات", "60,000.00", `${people.contractorArabic}، آيبان ${people.iban}`],
    ]
      .map(
        (row) =>
          `<w:tr>${row.map((text, column) => cell(para(run(text, rtl), bidi), { width: widths[column] as number })).join("")}</w:tr>`,
      )
      .join("") +
    "</w:tbl>";
  const body =
    para(run("عقد تقديم خدمات", rtl), `<w:pStyle w:val="Title"/>${bidi}`) +
    para(
      run("أُبرم هذا العقد في 14 مارس 2026 بين ", rtl) +
        run(people.companyArabic, bold) +
        run(" (”الشركة“)، وتمثلها السيدة ", rtl) +
        run(people.signerArabic, bold) +
        run("، والسيد ", rtl) +
        run(people.contractorArabic, bold) +
        run(
          `، هوية وطنية رقم ${people.nationalId}، وعنوانه 12 شارع النخيل، الرياض (”المتعاقد“).`,
          rtl,
        ),
      `${bidi}<w:jc w:val="both"/>`,
    ) +
    para(run("نطاق الخدمات", rtl), `<w:pStyle w:val="Heading1"/>${bidi}`) +
    para(
      run("يمسح المتعاقد مسارات الشركة الساحلية ويسلّم دراسة مكتوبة.", rtl),
      `${bidi}${numbered(0)}`,
    ) +
    para(run("يحفظ المتعاقد سجلات الشركة سرية لمدة خمس سنوات.", rtl), `${bidi}${numbered(0)}`) +
    para(run("الأتعاب والدفع", rtl), `<w:pStyle w:val="Heading1"/>${bidi}`) +
    schedule;
  return docxPackage({
    body,
    header,
    footer,
    media: { "logo.png": await logoPng(), "signature.png": await signaturePng() },
  });
};

/**
 * A board report of two sections, each with a header of its own: a chart of people's names with
 * the workbook it was drawn from, a diagram, a text box with the copy Word keeps of it for older
 * programs, a mail link with its field code, a picture described by whose signature it is, a
 * watermark, a comment and a tracked insertion by a named reviewer, and a form's data beside it.
 */
export const boardReportDocx = async (): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const chart: ChartSpec = {
    title: `Fees approved by ${people.signer}`,
    categoryTitle: "Milestone owner",
    valueTitle: "SAR thousands",
    categories: [people.contractor, people.analyst],
    series: [
      { name: "Invoiced", values: [45, 21.75] },
      { name: "Paid", values: [30, 21.75], color: "4F8A5B" },
    ],
  };
  const boxed = `Routing copy for ${people.contractor}: ${people.phone}`;
  const textBox =
    '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="3429000" cy="457200"/><wp:docPr id="7" name="Text Box 7"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="1F3864"/></a:solidFill></a:ln></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${para(run(boxed))}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shape style="width:270pt;height:36pt"><v:textbox><w:txbxContent>${para(run(boxed))}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const framed = (id: number, name: string, width: number, height: number, graphic: string) =>
    `<w:r><w:drawing><wp:inline><wp:extent cx="${width * EMU_PER_POINT}" cy="${height * EMU_PER_POINT}"/><wp:docPr id="${id}" name="${name}"/>${graphic}</wp:inline></w:drawing></w:r>`;
  const section = (header: string) =>
    `<w:sectPr><w:headerReference w:type="default" r:id="${header}"/><w:footerReference w:type="default" r:id="rId3"/>${A4}</w:sectPr>`;
  const body =
    para(run("BOARD REPORT: Q1 2026"), '<w:pStyle w:val="Title"/>') +
    para(
      run("Prepared for the board by ") +
        run(people.signer, "<w:b/><w:bCs/>") +
        run(". Questions to ") +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        `<w:r><w:instrText xml:space="preserve"> HYPERLINK "mailto:${people.email}" </w:instrText></w:r>` +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        run("the finance office", '<w:color w:val="0563C1"/><w:u w:val="single"/>') +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        run(", or ") +
        `<w:hyperlink r:id="rId20" w:tooltip="Write to ${people.analyst}">${run("the analyst", '<w:color w:val="0563C1"/><w:u w:val="single"/>')}</w:hyperlink>` +
        run(".") +
        '<w:r><w:commentReference w:id="0"/></w:r>',
    ) +
    para(run("Fees by milestone"), '<w:pStyle w:val="Heading1"/>') +
    para(
      framed(
        5,
        "Chart 1",
        432,
        230,
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId10"/></a:graphicData></a:graphic>',
      ),
    ) +
    para(
      `<w:ins w:id="12" w:author="${people.analyst}" w:date="2026-03-20T08:30:00Z">${run("Figures were checked against the ledger on 20 March.")}</w:ins>`,
    ) +
    para(run("Who signs what"), '<w:pStyle w:val="Heading1"/>') +
    para(framed(6, "Diagram 2", 432, 90, diagramFrame("rId11"))) +
    para(textBox) +
    para(
      `<w:r><w:drawing><wp:inline><wp:extent cx="${180 * EMU_PER_POINT}" cy="${60 * EMU_PER_POINT}"/><wp:docPr id="8" name="Picture 8" descr="Signature of ${people.signer}"/>` +
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="8" name="signature.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="rId8"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>',
      `${section("rId1")}`,
    ) +
    para(run("Annex: contacts"), '<w:pStyle w:val="Heading1"/>') +
    para(run(`${people.contractor}, national ID ${people.nationalId}, IBAN ${people.iban}.`));
  const header = (text: string, extra = "") =>
    `${XML}<w:hdr ${W}>${para(run(text, '<w:color w:val="595959"/><w:sz w:val="18"/>'), '<w:pStyle w:val="Header"/>')}${extra}</w:hdr>`;
  const types = (names: ReadonlyArray<string>, type: string) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`,
      ]),
    );
  return zipOf({
    "[Content_Types].xml": contentTypes({
      ...types(["word/document.xml"], "document.main"),
      ...types(["word/styles.xml"], "styles"),
      ...types(["word/header1.xml", "word/header2.xml"], "header"),
      ...types(["word/footer1.xml"], "footer"),
      ...types(["word/comments.xml"], "comments"),
      "word/theme/theme1.xml": "application/vnd.openxmlformats-officedocument.theme+xml",
      "word/charts/chart1.xml": "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
    }),
    "_rels/.rels": relations([["rId1", "officeDocument", "word/document.xml"]]),
    "docProps/core.xml": CORE,
    "docProps/app.xml": APP,
    "customXml/item1.xml": `${XML}<approval xmlns="urn:najdharbor:forms" approver="${people.signer}"><reviewer>${people.analyst}</reviewer><account>${people.secondIban}</account></approval>`,
    "word/document.xml": `${XML}<w:document ${W}><w:body>${body}${section("rId2")}</w:body></w:document>`,
    "word/_rels/document.xml.rels": relations([
      ["rId1", "header", "header1.xml"],
      ["rId2", "header", "header2.xml"],
      ["rId3", "footer", "footer1.xml"],
      ["rId4", "styles", "styles.xml"],
      ["rId6", "comments", "comments.xml"],
      ["rId7", "theme", "theme/theme1.xml"],
      ["rId8", "image", "media/signature.png"],
      ["rId10", "chart", "charts/chart1.xml"],
      ["rId11", "diagramData", "diagrams/data1.xml"],
      ["rId12", "diagramDrawing", "diagrams/drawing1.xml"],
    ]).replace(
      "</Relationships>",
      `<Relationship Id="rId20" Type="${REL}/hyperlink" Target="mailto:${people.email}?subject=Board%20report" TargetMode="External"/></Relationships>`,
    ),
    "word/styles.xml": WORD_STYLES,
    "word/theme/theme1.xml": WORD_THEME,
    "word/header1.xml": header(`${people.company} · Board report`),
    // The second section's header: who the annex is for, and a watermark across the page.
    "word/header2.xml": header(
      `Annex, held by ${people.analyst}`,
      `<w:p><w:r><w:pict><v:shape type="#_x0000_t136" style="width:400pt;height:100pt"><v:textpath style="font-family:Calibri" string="Draft for ${people.signer}"/></v:shape></w:pict></w:r></w:p>`,
    ),
    "word/footer1.xml": `${XML}<w:ftr ${W}>${para(run(`${people.company} · ${people.email}`), '<w:pStyle w:val="Footer"/>')}</w:ftr>`,
    "word/comments.xml": `${XML}<w:comments ${W}><w:comment w:id="0" w:author="${people.analyst}" w:initials="MH">${para(run(`Confirm the figures with ${people.contractor} first.`))}</w:comment></w:comments>`,
    "word/media/signature.png": await signaturePng(),
    ...(await chartParts("word", 1, chart)),
    ...diagramParts(
      "word",
      [
        [people.signer, "Approves"],
        [people.contractor, "Delivers"],
      ],
      { width: 5486400, height: 1143000 },
      "rId12",
    ),
  });
};

/**
 * A contract of many pages, for measuring what a long document costs to send and to draw: the
 * same clauses over and over, with a page break Word wrote down after every few.
 */
export const longContractDocx = async (pages: number): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const clause = (index: number) =>
    para(
      run(
        `${index}. The Contractor, ${people.contractor}, reports to ${people.signer} at ${people.company} on the state of route ${index}, ` +
          "and the Company pays each undisputed invoice within thirty days of receiving it, by transfer to the account named in the schedule to this Agreement.",
      ),
      '<w:jc w:val="both"/>',
    );
  let body = para(run("MASTER SERVICE AGREEMENT"), '<w:pStyle w:val="Title"/>');
  for (let page = 0; page < pages; page += 1) {
    for (let index = 0; index < 9; index += 1) {
      const text = clause(page * 9 + index + 1);
      body +=
        index === 0 && page > 0 ? text.replace("<w:r>", "<w:r><w:lastRenderedPageBreak/>") : text;
    }
  }
  return docxPackage({
    body,
    header: para(run(people.company, "<w:b/>"), '<w:pStyle w:val="Header"/>'),
    footer: para(run(people.email), '<w:pStyle w:val="Footer"/>'),
    media: { "logo.png": await logoPng(), "signature.png": await signaturePng() },
  });
};

const P =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  `xmlns:r="${REL}" ` +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';

const SLIDE_WIDTH = 12192000;
const SLIDE_HEIGHT = 6858000;

const xfrm = (x: number, y: number, width: number, height: number, tag = "a:xfrm"): string =>
  `<${tag}><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></${tag}>`;

/** A paragraph of a slide. `props` are the attributes and inner XML of its `a:pPr`. */
const slidePara = (
  runs: ReadonlyArray<string | { text: string; props: string }>,
  props: { attributes?: string; inner?: string } = {},
): string =>
  `<a:p>${props.attributes === undefined && props.inner === undefined ? "" : `<a:pPr ${props.attributes ?? ""}>${props.inner ?? ""}</a:pPr>`}${runs
    .map((entry) => {
      const text = typeof entry === "string" ? entry : entry.text;
      const runProps = typeof entry === "string" ? 'lang="en-US"' : entry.props;
      return `<a:r><a:rPr ${runProps}/><a:t>${escape(text)}</a:t></a:r>`;
    })
    .join("")}</a:p>`;

const placeholder = (id: number, type: string, paragraphs: string, index?: number): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type} ${id}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"${index === undefined ? "" : ` idx="${index}"`}/></p:nvPr></p:nvSpPr><p:spPr/>` +
  `<p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;

const textShape = (
  id: number,
  box: readonly [number, number, number, number],
  paragraphs: string,
  look = "",
  body = '<a:bodyPr wrap="square" rtlCol="0"/>',
): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${look}</p:spPr>` +
  `<p:txBody>${body}<a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;

const pictureShape = (
  id: number,
  relation: string,
  box: readonly [number, number, number, number],
): string =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relation}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
  `<p:spPr>${xfrm(...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;

const slideXml = (shapes: string, extra = ""): string =>
  `${XML}<p:sld ${P}><p:cSld>${extra}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

const notesXml = (text: string): string =>
  `${XML}<p:notes ${P}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
  `${placeholder(3, "body", slidePara([text]), 1)}</p:spTree></p:cSld></p:notes>`;

const DECK_THEME = WORD_THEME.replace(
  'name="Harbor"><a:themeElements>',
  'name="Harbor Deck"><a:themeElements>',
);

const levelStyle = (level: number, size: number, margin: number, bullet: boolean): string =>
  `<a:lvl${level}pPr marL="${margin}" indent="${bullet ? -285750 : 0}" algn="l">${bullet ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' : "<a:buNone/>"}` +
  `<a:defRPr sz="${size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${level}pPr>`;

/** What the master writes at the foot of every slide: the company, and who prepared the deck. */
export const DECK_FOOTER = `${FIXTURE_PEOPLE.company} · Prepared by ${FIXTURE_PEOPLE.signer} · Confidential`;
export const DECK_FOOTER_ARABIC = `${FIXTURE_PEOPLE.companyArabic} · سري`;

/** The chart of the deck's fourth slide: revenue for each account lead, by who owns the deal. */
export const DECK_CHART: ChartSpec = {
  title: "Revenue by account lead, SAR millions",
  categoryTitle: "Account lead",
  valueTitle: "SAR millions",
  categories: [FIXTURE_PEOPLE.analyst, "Jubail port", "Dammam port"],
  series: [
    { name: FIXTURE_PEOPLE.signer, values: [41.2, 28.5, 33.1] },
    { name: FIXTURE_PEOPLE.contractor, values: [18.4, 36.9, 22.7], color: "F2B233" },
  ],
};

/** The chart of the Arabic slide: the same in Arabic, its categories from the right. */
export const DECK_CHART_ARABIC: ChartSpec = {
  title: "الإيرادات حسب المسؤول",
  categories: [FIXTURE_PEOPLE.contractorArabic, FIXTURE_PEOPLE.signerArabic],
  series: [{ name: "الربع الأول", values: [36.9, 41.2] }],
  reversed: true,
};

const MASTER =
  `${XML}<p:sldMaster ${P}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
  // A band along the top, the company's mark, and a line of small print: on every slide.
  `<p:sp><p:nvSpPr><p:cNvPr id="20" name="Band"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, SLIDE_WIDTH, 228600)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>` +
  pictureShape(21, "rId3", [11049000, 457200, 685800, 685800]) +
  textShape(
    22,
    [609600, 6309360, 7315200, 320040],
    slidePara([{ text: DECK_FOOTER, props: 'lang="en-US" sz="1100"' }]),
  ) +
  // The same small print in Arabic, at the far edge.
  textShape(
    23,
    [7924800, 6309360, 3657600, 320040],
    slidePara([{ text: DECK_FOOTER_ARABIC, props: 'lang="ar-SA" sz="1100"' }], {
      attributes: 'algn="r" rtl="1"',
    }),
  ) +
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(609600, 457200, 10058400, 1143000)}</p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>` +
  `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(609600, 1752600, 10972800, 4343400)}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>` +
  '</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>' +
  '<p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="3600" b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle>' +
  `<p:bodyStyle>${levelStyle(1, 2400, 342900, true)}${levelStyle(2, 2000, 742950, true)}</p:bodyStyle>` +
  `<p:otherStyle>${levelStyle(1, 1800, 0, false)}</p:otherStyle></p:txStyles></p:sldMaster>`;

const layoutXml = (name: string, shapes: string, background = ""): string =>
  `${XML}<p:sldLayout ${P} type="${name}"><p:cSld name="${name}">${background}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const TITLE_LAYOUT = layoutXml(
  "title",
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(1524000, 1905000, 9144000, 1470025)}</p:spPr>` +
    '<p:txBody><a:bodyPr anchor="b"/><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>' +
    `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(1524000, 3581400, 9144000, 1295400)}</p:spPr>` +
    '<p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="2000"><a:solidFill><a:srgbClr val="DCE6F2"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>',
  '<p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="1F3864"/></a:gs><a:gs pos="100000"><a:srgbClr val="2F6F9F"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="1"/></a:gradFill></p:bgPr></p:bg>',
);

const CONTENT_LAYOUT = layoutXml(
  "obj",
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>' +
    '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>',
);

const tableCell = (text: string, look = "", props = 'lang="en-US" sz="1600"'): string =>
  `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${slidePara([{ text, props }])}</a:txBody><a:tcPr>${look}</a:tcPr></a:tc>`;

/**
 * A board deck of six slides on a master with a band, a logo and small print that names the
 * company and who prepared the deck: a title slide on a gradient, bullets beside a picture, a
 * payroll table, a bar chart of people's names with the workbook it was drawn from and speaker's
 * notes, a slide in Arabic that reads right to left with a chart of its own, and a diagram.
 */
export const boardDeckPptx = async (): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const slides = [
    {
      layout: 1,
      xml: slideXml(
        placeholder(2, "ctrTitle", slidePara(["Board Update: Q1 2026"])) +
          placeholder(
            3,
            "subTitle",
            slidePara([`Prepared by ${people.signer}, Chief Financial Officer`]) +
              slidePara([people.email]),
            1,
          ),
      ),
      rels: [] as ReadonlyArray<readonly [string, string, string]>,
      notes: undefined as string | undefined,
    },
    {
      layout: 2,
      xml: slideXml(
        placeholder(2, "title", slidePara(["People and accounts"])) +
          `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(609600, 1752600, 6096000, 3200400)}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>` +
          slidePara([`${people.contractor} leads the coastal route study`]) +
          slidePara(["Contract NHL-2026-0418, signed 14 March"], { attributes: 'lvl="1"' }) +
          slidePara([`${people.analyst} joins finance as senior analyst`]) +
          slidePara([`Reports to ${people.signer}`], { attributes: 'lvl="1"' }) +
          "</p:txBody></p:sp>" +
          pictureShape(5, "rId2", [7010400, 1752600, 4572000, 2857500]) +
          textShape(
            6,
            [7010400, 4800600, 4572000, 838200],
            slidePara([{ text: "Contractor account", props: 'lang="en-US" sz="1400" b="1"' }]) +
              slidePara([{ text: people.iban, props: 'lang="en-US" sz="1400"' }]),
            '<a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="BF9000"/></a:solidFill></a:ln>',
          ),
      ),
      rels: [["rId2", "image", "../media/quay.png"]] as const,
      notes: `Introduce ${people.contractor} in person. His national ID is ${people.nationalId}.`,
    },
    {
      layout: 2,
      xml: slideXml(
        placeholder(2, "title", slidePara(["Payroll for March"])) +
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(609600, 1905000, 10972800, 2286000, "p:xfrm")}` +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>' +
          '<a:tblGrid><a:gridCol w="3657600"/><a:gridCol w="2743200"/><a:gridCol w="4572000"/></a:tblGrid>' +
          [
            ["Employee", "Net pay (SAR)", "IBAN"],
            [people.signer, "38,500.00", people.secondIban],
            [people.analyst, "21,750.00", people.iban],
            [people.contractor, "45,000.00", people.iban],
          ]
            .map((row) => `<a:tr h="457200">${row.map((text) => tableCell(text)).join("")}</a:tr>`)
            .join("") +
          `<a:tr h="457200"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:lstStyle/>${slidePara([{ text: "Total paid", props: 'lang="en-US" sz="1600" b="1"' }])}</a:txBody><a:tcPr/></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></a:txBody><a:tcPr/></a:tc>${tableCell("105,250.00", "", 'lang="en-US" sz="1600" b="1"')}</a:tr>` +
          "</a:tbl></a:graphicData></a:graphic></p:graphicFrame>",
      ),
      rels: [] as ReadonlyArray<readonly [string, string, string]>,
      notes: undefined,
    },
    {
      layout: 2,
      xml: slideXml(
        placeholder(2, "title", slidePara(["Revenue by quarter"])) +
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(609600, 1752600, 7010400, 4114800, "p:xfrm")}` +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>' +
          `<p:sp><p:nvSpPr><p:cNvPr id="5" name="Callout"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(8001000, 2286000, 3581400, 1828800)}<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom></p:spPr>` +
          '<p:style><a:lnRef idx="2"><a:schemeClr val="accent1"><a:shade val="50000"/></a:schemeClr></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>' +
          `<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/>${slidePara([{ text: "Up 18% on last year", props: 'lang="en-US" sz="2000" b="1"' }], { attributes: 'algn="ctr"' })}${slidePara([{ text: `Figures checked by ${people.analyst}`, props: 'lang="en-US" sz="1400"' }], { attributes: 'algn="ctr"' })}</p:txBody></p:sp>`,
      ),
      rels: [["rId2", "chart", "../charts/chart1.xml"]] as const,
      notes: `If asked, ${people.signer} has the audited figures. Call ${people.phone}.`,
    },
    {
      layout: 2,
      xml: slideXml(
        placeholder(
          2,
          "title",
          slidePara([{ text: "الأشخاص والحسابات", props: 'lang="ar-SA"' }], {
            attributes: 'algn="r" rtl="1"',
          }),
        ) +
          placeholder(
            3,
            "body",
            slidePara(
              [
                {
                  text: `يقود ${people.contractorArabic} دراسة المسارات الساحلية`,
                  props: 'lang="ar-SA"',
                },
              ],
              { attributes: 'algn="r" rtl="1"' },
            ) +
              slidePara(
                [{ text: `تنضم ${people.signerArabic} إلى لجنة المراجعة`, props: 'lang="ar-SA"' }],
                { attributes: 'algn="r" rtl="1"' },
              ),
            1,
          ) +
          textShape(
            6,
            [609600, 4572000, 5486400, 685800],
            slidePara(
              [{ text: `حساب المتعاقد: ${people.iban}`, props: 'lang="ar-SA" sz="1600"' }],
              { attributes: 'algn="r" rtl="1"' },
            ),
            '<a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill>',
          ) +
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(6553200, 3200400, 5029200, 2895600, "p:xfrm")}` +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>',
      ),
      rels: [["rId2", "chart", "../charts/chart2.xml"]] as const,
      notes: undefined,
    },
    {
      layout: 2,
      xml: slideXml(
        placeholder(2, "title", slidePara(["Who signs what"])) +
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Diagram" descr="Sign-off chain drawn by ${people.analyst}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(609600, 2286000, 10972800, 2286000, "p:xfrm")}` +
          `${diagramFrame("rId2")}</p:graphicFrame>`,
      ),
      rels: [
        ["rId2", "diagramData", "../diagrams/data1.xml"],
        ["rId6", "diagramDrawing", "../diagrams/drawing1.xml"],
      ] as const,
      notes: undefined,
    },
  ];
  const parts: Record<string, string | Buffer> = {
    "[Content_Types].xml": contentTypes({
      "ppt/presentation.xml":
        "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
      "ppt/slideMasters/slideMaster1.xml":
        "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml",
      "ppt/slideLayouts/slideLayout1.xml":
        "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml",
      "ppt/slideLayouts/slideLayout2.xml":
        "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml",
      "ppt/theme/theme1.xml": "application/vnd.openxmlformats-officedocument.theme+xml",
      "ppt/charts/chart1.xml": "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
      ...Object.fromEntries(
        slides.map((_, index) => [
          `ppt/slides/slide${index + 1}.xml`,
          "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
        ]),
      ),
    }),
    "_rels/.rels": relations([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "docProps/core.xml": CORE,
    "ppt/presentation.xml":
      `${XML}<p:presentation ${P}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>` +
      slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("") +
      `</p:sldIdLst><p:sldSz cx="${SLIDE_WIDTH}" cy="${SLIDE_HEIGHT}"/><p:notesSz cx="6858000" cy="9144000"/>` +
      '<p:defaultTextStyle><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>',
    "ppt/_rels/presentation.xml.rels": relations([
      ["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
      ...slides.map(
        (_, index) => [`rId${index + 2}`, "slide", `slides/slide${index + 1}.xml`] as const,
      ),
    ]),
    "ppt/theme/theme1.xml": DECK_THEME,
    "ppt/slideMasters/slideMaster1.xml": MASTER,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": relations([
      ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
      ["rId2", "slideLayout", "../slideLayouts/slideLayout2.xml"],
      ["rId3", "image", "../media/logo.png"],
      ["rId4", "theme", "../theme/theme1.xml"],
    ]),
    "ppt/slideLayouts/slideLayout1.xml": TITLE_LAYOUT.replace(
      "<p:sldLayout ",
      '<p:sldLayout showMasterSp="0" ',
    ),
    "ppt/slideLayouts/slideLayout2.xml": CONTENT_LAYOUT,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relations([
      ["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"],
    ]),
    "ppt/slideLayouts/_rels/slideLayout2.xml.rels": relations([
      ["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"],
    ]),
    ...(await chartParts("ppt", 1, DECK_CHART)),
    ...(await chartParts("ppt", 2, DECK_CHART_ARABIC)),
    ...diagramParts(
      "ppt",
      [
        [people.signer, "Approves"],
        [people.analyst, "Reviews"],
        [people.contractor, "Delivers"],
      ],
      { width: 10972800, height: 2286000 },
      "rId6",
    ),
    "docProps/app.xml": APP,
    "ppt/media/logo.png": await logoPng(),
    "ppt/media/quay.png": await photoPng(),
  };
  let notesCount = 0;
  slides.forEach((slide, index) => {
    const name = `ppt/slides/slide${index + 1}.xml`;
    const rels: Array<readonly [string, string, string]> = [
      ["rId1", "slideLayout", `../slideLayouts/slideLayout${slide.layout}.xml`],
      ...slide.rels,
    ];
    if (slide.notes !== undefined) {
      notesCount += 1;
      parts[`ppt/notesSlides/notesSlide${notesCount}.xml`] = notesXml(slide.notes);
      parts[`ppt/notesSlides/_rels/notesSlide${notesCount}.xml.rels`] = relations([
        ["rId1", "slide", `../slides/slide${index + 1}.xml`],
      ]);
      rels.push(["rId9", "notesSlide", `../notesSlides/notesSlide${notesCount}.xml`]);
    }
    parts[name] = slide.xml;
    parts[`ppt/slides/_rels/slide${index + 1}.xml.rels`] = relations(rels);
  });
  return zipOf(parts);
};

/** A deck of many slides, for measuring what a long one costs: the same bullets on each. */
export const longDeckPptx = async (count: number): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const deck = await JSZip.loadAsync(await boardDeckPptx());
  const names: Array<string> = [];
  for (let index = 0; index < count; index += 1) {
    const name = `ppt/slides/slide${index + 1}.xml`;
    names.push(name);
    deck.file(
      name,
      slideXml(
        placeholder(2, "title", slidePara([`Route ${index + 1}: status`])) +
          placeholder(
            3,
            "body",
            Array.from({ length: 6 }, (_, line) =>
              slidePara([
                `${people.contractor} reported to ${people.signer} on leg ${line + 1} of route ${index + 1}`,
              ]),
            ).join(""),
            1,
          ),
      ),
    );
    deck.file(
      `ppt/slides/_rels/slide${index + 1}.xml.rels`,
      relations([["rId1", "slideLayout", "../slideLayouts/slideLayout2.xml"]]),
    );
  }
  for (const name of Object.keys(deck.files)) {
    if (/^ppt\/notesSlides\//u.test(name)) deck.remove(name);
  }
  deck.file(
    "ppt/presentation.xml",
    `${XML}<p:presentation ${P}><p:sldIdLst>${names.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${SLIDE_WIDTH}" cy="${SLIDE_HEIGHT}"/></p:presentation>`,
  );
  deck.file(
    "ppt/_rels/presentation.xml.rels",
    relations(
      names.map(
        (_, index) => [`rId${index + 2}`, "slide", `slides/slide${index + 1}.xml`] as const,
      ),
    ),
  );
  return deck.generateAsync({ type: "nodebuffer" });
};

type SheetCell =
  | string
  | number
  | { readonly formula: string; readonly value: number }
  | { readonly value: number; readonly style: number }
  | { readonly text: string; readonly style: number };

/**
 * A payroll workbook: March's payroll with a merged title, a filled header, dates and amounts,
 * the same list in Arabic on a right-to-left sheet, and a sheet named after a contractor. Beside
 * its cells the first sheet holds a chart, a text box, a comment, a mail link, a page footer,
 * and a formula and a named range that point at the contractor's sheet by its name.
 */
export const payrollXlsx = async (): Promise<Buffer> => {
  const people = FIXTURE_PEOPLE;
  const strings: Array<string> = [];
  const shared = (text: string): number => {
    const index = strings.indexOf(text);
    return index === -1 ? strings.push(text) - 1 : index;
  };
  // 1 title, 2 header, 3 date, 4 amount, 5 total label, 6 total amount.
  const sheetXml = (
    rows: ReadonlyArray<ReadonlyArray<SheetCell>>,
    options: { widths: ReadonlyArray<number>; merges: ReadonlyArray<string>; rtl?: boolean },
  ): string =>
    `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"${options.rtl === true ? ' rightToLeft="1"' : ""}/></sheetViews>` +
    `<cols>${options.widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols><sheetData>` +
    rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row
            .map((entry, c) => {
              const at = `r="${columnName(c)}${r + 1}"`;
              if (typeof entry === "number") return `<c ${at}><v>${entry}</v></c>`;
              if (typeof entry === "string")
                return entry === "" ? `<c ${at}/>` : `<c ${at} t="s"><v>${shared(entry)}</v></c>`;
              if ("formula" in entry)
                return `<c ${at} s="4"><f>${entry.formula}</f><v>${entry.value}</v></c>`;
              if ("value" in entry) return `<c ${at} s="${entry.style}"><v>${entry.value}</v></c>`;
              return `<c ${at} s="${entry.style}" t="s"><v>${shared(entry.text)}</v></c>`;
            })
            .join("")}</row>`,
      )
      .join("") +
    `</sheetData>${options.merges.length === 0 ? "" : `<mergeCells count="${options.merges.length}">${options.merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`}</worksheet>`;
  const header = (text: string) => ({ text, style: 2 });
  const staff = [
    [people.signer, "1098765432", 46082, 38500, people.secondIban],
    [people.analyst, "1087654329", 46096, 21750, people.iban],
    [people.contractor, "2098765433", 46099, 45000, people.iban],
  ] as const;
  const march = sheetXml(
    [
      [{ text: `${people.company}: payroll for March 2026`, style: 1 }, "", "", "", ""],
      [
        header("Employee"),
        header("National ID"),
        header("Paid on"),
        header("Net pay"),
        header("IBAN"),
      ],
      ...staff.map(([name, id, day, pay, iban]) => [
        name,
        id,
        { value: day, style: 3 },
        { value: pay, style: 4 },
        iban,
      ]),
      [{ text: "Total", style: 5 }, "", "", { value: 105250, style: 6 }, ""],
      // A figure brought over from the contractor's own sheet, by the sheet's name.
      ["Contractor invoices", "", "", { formula: `'${people.contractor}'!B2`, value: 45000 }, ""],
    ],
    { widths: [28, 16, 14, 16, 30], merges: ["A1:E1", "A6:C6"] },
  );
  const arabic = sheetXml(
    [
      [header("الموظف"), header("رقم الهوية"), header("صافي الراتب"), header("الآيبان")],
      [people.signerArabic, "1098765432", { value: 38500, style: 4 }, people.secondIban],
      [people.contractorArabic, "2098765433", { value: 45000, style: 4 }, people.iban],
    ],
    { widths: [24, 16, 16, 30], merges: [], rtl: true },
  );
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  // A sheet for one contractor, named after him, that the first sheet's notes point at.
  const contractor = sheetXml(
    [
      [header("Invoice"), header("Amount")],
      ["NHL-2026-0418", { value: 45000, style: 4 }],
    ],
    { widths: [20, 16], merges: [] },
  );
  const chart: ChartSpec = {
    title: "Net pay for March",
    categories: staff.map(([name]) => name),
    series: [{ name: "Net pay", values: staff.map(([, , , pay]) => pay) }],
    sheet: "'March 2026'",
  };
  // What a sheet holds beside its cells: a link, a note on who to ask, and a drawing.
  const beside =
    `<hyperlinks><hyperlink ref="A3" r:id="rId2" display="${people.signer}" tooltip="Write to ${people.signer}"/></hyperlinks>` +
    `<headerFooter><oddFooter>&amp;LPrepared by ${people.analyst}&amp;RPage &amp;P</oddFooter></headerFooter>` +
    '<drawing r:id="rId1"/><legacyDrawing r:id="rId3"/>';
  const XDR =
    'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"`;
  const anchor = (from: number, to: number, inner: string) =>
    `<xdr:twoCellAnchor><xdr:from><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${from}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>13</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${to}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>${inner}<xdr:clientData/></xdr:twoCellAnchor>`;
  const extras: Record<string, string | Buffer> = {
    "docProps/app.xml": APP,
    "xl/worksheets/sheet3.xml": contractor,
    "xl/worksheets/_rels/sheet1.xml.rels": relations([
      ["rId1", "drawing", "../drawings/drawing1.xml"],
      ["rId3", "vmlDrawing", "../drawings/vmlDrawing1.vml"],
      ["rId4", "comments", "../comments1.xml"],
    ]).replace(
      "</Relationships>",
      `<Relationship Id="rId2" Type="${REL}/hyperlink" Target="mailto:${people.email}" TargetMode="External"/></Relationships>`,
    ),
    "xl/comments1.xml":
      `${XML}<comments xmlns="${main}"><authors><author>${people.analyst}</author></authors><commentList>` +
      `<comment ref="E5" authorId="0"><text><r><t xml:space="preserve">Confirm this IBAN with ${people.contractor} before paying.</t></r></text></comment></commentList></comments>`,
    "xl/drawings/vmlDrawing1.vml":
      '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel"><v:shape type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Row>4</x:Row><x:Column>4</x:Column></x:ClientData></v:shape></xml>',
    "xl/drawings/drawing1.xml":
      `${XML}<xdr:wsDr ${XDR}>` +
      anchor(
        1,
        16,
        '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame>',
      ) +
      anchor(
        17,
        20,
        `<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="3" name="TextBox 2" descr="Sign-off note from ${people.signer}"/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
          `<xdr:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1100"/><a:t>Approved for payment by ${people.signer}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`,
      ) +
      "</xdr:wsDr>",
    "xl/drawings/_rels/drawing1.xml.rels": relations([["rId1", "chart", "../charts/chart1.xml"]]),
    "xl/charts/chart1.xml": chartXml(chart).replace(
      /<c:externalData[\s\S]*?<\/c:externalData>/u,
      "",
    ),
  };
  return zipOf({
    ...extras,
    "[Content_Types].xml": contentTypes({
      "xl/workbook.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
      "xl/worksheets/sheet1.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
      "xl/worksheets/sheet2.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
      "xl/worksheets/sheet3.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
      "xl/charts/chart1.xml": "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
      "xl/drawings/drawing1.xml": "application/vnd.openxmlformats-officedocument.drawing+xml",
      "xl/comments1.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml",
      "xl/styles.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml",
      "xl/sharedStrings.xml":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
    }),
    "_rels/.rels": relations([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "docProps/core.xml": CORE,
    "xl/workbook.xml":
      `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>` +
      `<sheet name="March 2026" sheetId="1" r:id="rId1"/><sheet name="الرواتب" sheetId="2" r:id="rId2"/><sheet name="${people.contractor}" sheetId="3" r:id="rId5"/></sheets>` +
      `<definedNames><definedName name="Contractor_Total" comment="Checked by ${people.analyst}">'${people.contractor}'!$B$2</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": relations([
      ["rId1", "worksheet", "worksheets/sheet1.xml"],
      ["rId2", "worksheet", "worksheets/sheet2.xml"],
      ["rId3", "styles", "styles.xml"],
      ["rId4", "sharedStrings", "sharedStrings.xml"],
      ["rId5", "worksheet", "worksheets/sheet3.xml"],
    ]),
    "xl/worksheets/sheet1.xml": march
      .replace("<worksheet ", `<worksheet xmlns:r="${REL}" `)
      .replace("</worksheet>", `${beside}</worksheet>`),
    "xl/worksheets/sheet2.xml": arabic,
    "xl/styles.xml":
      `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="d mmm yyyy"/><numFmt numFmtId="165" formatCode="&quot;SAR&quot; #,##0.00"/></numFmts>` +
      '<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1F3864"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3864"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E2F3"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment horizontal="center"/></xf>' +
      '<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="0" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="right"/></xf>' +
      '<xf numFmtId="165" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/></cellXfs></styleSheet>',
    "xl/sharedStrings.xml": `${XML}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map((text) => `<si><t>${escape(text)}</t></si>`).join("")}</sst>`,
  });
};
