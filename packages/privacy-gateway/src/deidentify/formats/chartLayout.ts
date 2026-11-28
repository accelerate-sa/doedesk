import { colorIn, type Palette } from "./drawingml.ts";
import type { OfficeChart, OfficeTextRef } from "./officeLayout.ts";
import {
  attr,
  child,
  childrenOf,
  descend,
  findAll,
  findFirst,
  numberAttr,
  type ReadPart,
  textOf,
  type XmlNode,
} from "./xmlTree.ts";

/**
 * A chart as what it shows: its kind, its series and the values the file keeps of the cells it
 * was drawn from. Every word on it is named by where it stands in the chart part's text, so a
 * mark is drawn on the chart itself. Nothing is worked out again from the workbook.
 */

/** The colours Office gives a chart's series where its theme names none. */
const OFFICE_ACCENTS = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];

/** More series or points than this are not drawn: a chart of thousands is a blur at any size. */
const MOST_SERIES = 24;
const MOST_POINTS = 240;

const DRAWN: Readonly<Record<string, { kind: "bar" | "pie"; line?: boolean }>> = {
  "c:barChart": { kind: "bar" },
  "c:bar3DChart": { kind: "bar" },
  "c:lineChart": { kind: "bar", line: true },
  "c:line3DChart": { kind: "bar", line: true },
  "c:pieChart": { kind: "pie" },
  "c:pie3DChart": { kind: "pie" },
  "c:doughnutChart": { kind: "pie" },
};

const isOn = (node: XmlNode | undefined): boolean => {
  const value = attr(node, "val");
  return node !== undefined && value !== "0" && value !== "false";
};

export const readChart = (part: ReadPart, palette: Palette): OfficeChart | undefined => {
  const chart = descend(part.root, "c:chartSpace", "c:chart");
  const plotArea = child(chart, "c:plotArea");
  if (chart === undefined || plotArea === undefined) return undefined;
  const refOf = (node: XmlNode | undefined): OfficeTextRef | null => {
    const place = node === undefined ? undefined : part.textAt.get(node.contentStart);
    return place === undefined || place.length === 0 ? null : [place.at, place.at + place.length];
  };
  const refsIn = (node: XmlNode | undefined): ReadonlyArray<OfficeTextRef> =>
    findAll(node, new Set(["a:t", "c:v"])).flatMap((text) => {
      const ref = refOf(text);
      return ref === null ? [] : [ref];
    });
  /** The points a series keeps of its cells, by their place in the series. */
  const pointsOf = (holder: XmlNode | undefined): ReadonlyArray<XmlNode | undefined> => {
    const source = holder?.children[0];
    // Of labels in several levels, the innermost is what stands under each point.
    const held =
      source === undefined || source.tag.endsWith("Lit")
        ? source
        : (findFirst(source, "c:lvl") ??
          source.children.find((node) => node.tag.endsWith("Cache")));
    const points: Array<XmlNode | undefined> = [];
    for (const point of childrenOf(held, "c:pt")) {
      const index = numberAttr(point, "idx") ?? points.length;
      if (index >= 0 && index < MOST_POINTS) points[index] = child(point, "c:v");
    }
    return Array.from(points);
  };
  const plots = plotArea.children.filter((node) => /^c:\w+Chart$/u.test(node.tag));
  const first = plots[0];
  const name = first?.tag.slice(2) ?? "chart";
  const kind = first === undefined ? "other" : (DRAWN[first.tag]?.kind ?? "other");
  const accents = [1, 2, 3, 4, 5, 6].map(
    (index) => palette.theme.colors.get(`accent${index}`) ?? (OFFICE_ACCENTS[index - 1] as string),
  );
  const accent = (index: number): string => accents[index % accents.length] as string;
  const inkOf = (look: XmlNode | undefined, line: boolean): string | undefined =>
    (line ? undefined : colorIn(child(look, "a:solidFill"), palette)) ??
    colorIn(descend(look, "a:ln", "a:solidFill"), palette) ??
    colorIn(child(look, "a:solidFill"), palette);

  const series: Array<OfficeChart["series"][number]> = [];
  let categories: ReadonlyArray<OfficeTextRef | null> = [];
  for (const plot of kind === "other" ? [] : plots) {
    const drawn = DRAWN[plot.tag];
    // A chart of two kinds is drawn where both stand on the same axes: bars with a line over them.
    if (drawn === undefined || drawn.kind !== kind) continue;
    const labelled = isOn(descend(plot, "c:dLbls", "c:showVal"));
    for (const node of childrenOf(plot, "c:ser")) {
      if (series.length >= MOST_SERIES) break;
      const index = numberAttr(child(node, "c:idx"), "val") ?? series.length;
      if (categories.length === 0) categories = pointsOf(child(node, "c:cat")).map(refOf);
      const values = pointsOf(child(node, "c:val"));
      const own = child(node, "c:dLbls");
      const showsValues = own === undefined ? labelled : isOn(child(own, "c:showVal"));
      const colors = new Map<number, string>();
      for (const point of childrenOf(node, "c:dPt")) {
        const color = inkOf(child(point, "c:spPr"), false);
        const at = numberAttr(child(point, "c:idx"), "val");
        if (color !== undefined && at !== undefined) colors.set(at, color);
      }
      const title = child(node, "c:tx");
      series.push({
        name: refOf(findFirst(title, "c:v")),
        ...(drawn.line === true ? { line: true } : {}),
        color: inkOf(child(node, "c:spPr"), drawn.line === true) ?? accent(index),
        ...(kind === "pie"
          ? { colors: values.map((_, at) => colors.get(at) ?? accent(at)) }
          : colors.size === 0
            ? {}
            : { colors: values.map((_, at) => colors.get(at) ?? "") }),
        values: values.map((value) => {
          const number = value === undefined ? Number.NaN : Number(textOf(part.xml, value));
          return Number.isFinite(number) ? number : null;
        }),
        ...(showsValues ? { labels: values.map(refOf) } : {}),
      });
    }
  }

  const axisTitle = (tag: string) => refsIn(child(child(plotArea, tag), "c:title"));
  const stated = refsIn(child(chart, "c:title"));
  const only = series.length === 1 ? series[0]?.name : null;
  // A chart of one series with no title of its own is headed by the series' name.
  const title =
    stated.length > 0 || only === null || only === undefined
      ? stated
      : isOn(child(chart, "c:autoTitleDeleted")) && child(chart, "c:title") === undefined
        ? []
        : [only];
  const legend = attr(descend(chart, "c:legend", "c:legendPos"), "val");
  const grouping = attr(child(first, "c:grouping"), "val");
  const hole = numberAttr(child(first, "c:holeSize"), "val");
  const category = child(plotArea, "c:catAx") ?? child(plotArea, "c:dateAx");
  return {
    part: part.name,
    name,
    kind: series.some((entry) => entry.values.some((value) => value !== null)) ? kind : "other",
    ...(attr(child(first, "c:barDir"), "val") === "bar" ? { horizontal: true } : {}),
    ...(grouping === "stacked"
      ? { stacked: "stacked" as const }
      : grouping === "percentStacked"
        ? { stacked: "percent" as const }
        : {}),
    ...(first?.tag === "c:doughnutChart" ? { hole: (hole ?? 50) / 100 } : {}),
    ...(attr(descend(category, "c:scaling", "c:orientation"), "val") === "maxMin"
      ? { reversed: true }
      : {}),
    title,
    categoryTitle: axisTitle(category?.tag ?? "c:catAx"),
    valueTitle: axisTitle("c:valAx"),
    ...(child(chart, "c:legend") === undefined
      ? {}
      : {
          legend:
            legend === "l"
              ? ("left" as const)
              : legend === "t"
                ? ("top" as const)
                : legend === "b"
                  ? ("bottom" as const)
                  : ("right" as const),
        }),
    categories,
    series,
  };
};
