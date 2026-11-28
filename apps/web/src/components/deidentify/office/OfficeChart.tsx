import type { DeidentifyOfficeChart, DeidentifyOfficeTextRef } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";
import { ChartColumnIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";

import { OfficePart, OfficeText, useOfficeMarks } from "./OfficeMarks";
import { colorOf, ticksFor, u } from "./officeStyle";

/**
 * A chart drawn from what its file keeps of it. The shapes are SVG; every word is the chart
 * part's own text set over them, so a value found in a title, a series name or a label is marked
 * on the chart and switched there, as it is on a page. It is drawn to be recognised, not to match
 * the program that made it line for line.
 */

/* oxlint-disable react/no-array-index-key -- A laid-out chart never changes: its bars, slices and labels keep their order. */

type Ref = DeidentifyOfficeTextRef;
type Series = DeidentifyOfficeChart["series"][number];

const PAPER = "#ffffff";
const INK = "#404040";
const FAINT = "#7f7f7f";
const RULE = "#d9d9d9";

const KIND_LABELS: Readonly<Record<string, string>> = {
  areaChart: msg("Area chart"),
  area3DChart: msg("Area chart"),
  scatterChart: msg("Scatter chart"),
  bubbleChart: msg("Bubble chart"),
  radarChart: msg("Radar chart"),
  stockChart: msg("Stock chart"),
  surfaceChart: msg("Surface chart"),
  surface3DChart: msg("Surface chart"),
};
const CHART_LABEL = msg("Chart", { $context: "a chart inside a document, shown as a box" });

interface Placed {
  readonly refs: ReadonlyArray<Ref>;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  /** Which edge of the words stands at `x`. */
  readonly anchor: "start" | "middle" | "end";
  /** Where `y` is: the words' top, their middle or their foot. */
  readonly base?: "top" | "middle" | "bottom";
  readonly bold?: boolean;
  readonly color?: string;
  /** The words read up the page: an axis's title beside it. */
  readonly upright?: boolean;
  /** The room the words have before they are cut short. */
  readonly room?: number;
  readonly swatch?: string;
}

/** Words of the chart set at a place on it, each stretch one that can be marked. */
function Words({ label }: { readonly label: Placed }) {
  const shift = label.anchor === "middle" ? "-50%" : label.anchor === "end" ? "-100%" : "0";
  const lift = label.base === "middle" ? "-50%" : label.base === "bottom" ? "-100%" : "0";
  const style: CSSProperties = {
    left: u(label.x),
    top: u(label.y),
    fontSize: u(label.size),
    lineHeight: 1.25,
    fontWeight: label.bold === true ? 600 : undefined,
    color: label.color ?? INK,
    maxWidth: label.room === undefined ? undefined : u(label.room),
    transform: label.upright
      ? "translate(-50%, -50%) rotate(-90deg)"
      : `translate(${shift}, ${lift})`,
  };
  return (
    <span className="absolute flex items-center overflow-hidden whitespace-nowrap" style={style}>
      {label.swatch === undefined ? null : (
        <span
          aria-hidden="true"
          className="me-[0.4em] inline-block size-[0.7em] shrink-0"
          style={{ backgroundColor: label.swatch }}
        />
      )}
      <bdi className="min-w-0 truncate">
        {label.refs.map(([start, end]) => (
          <OfficeText inline={{ type: "text", start, end, style: -1 }} key={start} />
        ))}
      </bdi>
    </span>
  );
}

/** How wide a run of words is, near enough to give each label its room. */
const widthOf = (length: number, size: number): number => length * size * 0.56;

const lengthOf = (refs: ReadonlyArray<Ref | null>): number =>
  refs.reduce((sum, ref) => sum + (ref === null ? 0 : ref[1] - ref[0]), 0);

const written = (value: number): string =>
  Math.abs(value) >= 10000
    ? new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value)
    : String(Math.round(value * 100) / 100);

interface Drawn {
  readonly shapes: ReactNode;
  readonly labels: ReadonlyArray<Placed>;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const seriesColor = (series: Series, point: number): string =>
  colorOf(series.colors?.[point]) ?? colorOf(series.color) ?? "#4472c4";

/** Bars and lines on a pair of axes. */
const drawAxes = (chart: DeidentifyOfficeChart, box: Box, size: number): Drawn => {
  const labels: Array<Placed> = [];
  const count = Math.max(
    chart.categories.length,
    ...chart.series.map((series) => series.values.length),
  );
  const bars = chart.series.filter((series) => series.line !== true);
  const stacked = chart.stacked !== undefined;
  const totals = Array.from({ length: count }, (_, at) =>
    bars.reduce((sum, series) => sum + Math.abs(series.values[at] ?? 0), 0),
  );
  const share = (series: Series, at: number): number => {
    const value = series.values[at] ?? 0;
    return chart.stacked === "percent" ? (value / (totals[at] || 1)) * 100 : value;
  };
  const heights = Array.from({ length: count }, (_, at) => {
    const values = bars.map((series) => share(series, at));
    const above = values.filter((value) => value > 0);
    const below = values.filter((value) => value < 0);
    return stacked
      ? [below.reduce((sum, value) => sum + value, 0), above.reduce((sum, value) => sum + value, 0)]
      : [Math.min(0, ...values), Math.max(0, ...values)];
  });
  const lines = chart.series.flatMap((series) =>
    series.line === true ? series.values.filter((value) => value !== null) : [],
  );
  const ticks = ticksFor(
    Math.min(...heights.map(([low]) => low as number), ...lines),
    Math.max(...heights.map(([, high]) => high as number), ...lines),
  );
  const low = ticks[0] ?? 0;
  const high = ticks.at(-1) ?? 1;
  const across = chart.horizontal === true;
  const far = chart.reversed === true;
  const tickWords = ticks.map(written);
  const tickRoom = across
    ? size * 1.7
    : Math.max(...tickWords.map((word) => widthOf(word.length, size))) + size * 0.8;
  const longest = Math.max(0, ...chart.categories.map((ref) => lengthOf([ref])));
  const categoryRoom = across
    ? Math.min(box.width * 0.34, widthOf(longest, size) + size)
    : size * 1.9;
  // The plot: what is left once the axes have the room their words take.
  const left = box.x + (across ? (far ? 0 : categoryRoom) : far ? 0 : tickRoom);
  const right = box.x + box.width - (across ? (far ? categoryRoom : 0) : far ? tickRoom : 0);
  const top = box.y + size * 0.9;
  const bottom = box.y + box.height - (across ? tickRoom : categoryRoom);
  const plot = { x: left, y: top, width: Math.max(1, right - left), height: bottom - top };
  if (plot.height <= 4 || count === 0) return { shapes: null, labels };
  /** Where a value stands along the value axis, from its start. */
  const along = (value: number): number =>
    ((value - low) / (high - low || 1)) * (across ? plot.width : plot.height);
  const valueAt = (value: number): number =>
    across
      ? far
        ? plot.x + plot.width - along(value)
        : plot.x + along(value)
      : plot.y + plot.height - along(value);
  const band = (across ? plot.height : plot.width) / count;
  /** The start of a category's band: from the left, or from the right for a chart that runs so. */
  const bandAt = (at: number): number =>
    across
      ? plot.y + plot.height - (at + 1) * band
      : far
        ? plot.x + plot.width - (at + 1) * band
        : plot.x + at * band;
  const shapes: Array<ReactNode> = [];
  ticks.forEach((tick, index) => {
    const at = valueAt(tick);
    shapes.push(
      across ? (
        <line
          key={`g${tick}`}
          stroke={RULE}
          x1={at}
          x2={at}
          y1={plot.y}
          y2={plot.y + plot.height}
        />
      ) : (
        <line key={`g${tick}`} stroke={RULE} x1={plot.x} x2={plot.x + plot.width} y1={at} y2={at} />
      ),
    );
    // Numbers an axis is ruled at are worked out here: they are not the file's text.
    shapes.push(
      <text
        dominantBaseline={across ? "hanging" : "central"}
        fill={FAINT}
        fontSize={size * 0.9}
        key={`t${tick}`}
        textAnchor={across ? "middle" : far ? "start" : "end"}
        x={across ? at : far ? plot.x + plot.width + size * 0.4 : plot.x - size * 0.4}
        y={across ? plot.y + plot.height + size * 0.4 : at}
      >
        {tickWords[index]}
      </text>,
    );
  });
  const thick = stacked || bars.length === 0 ? band * 0.6 : (band * 0.72) / bars.length;
  const inset = (band - (stacked ? thick : thick * Math.max(1, bars.length))) / 2;
  const rise = Array.from({ length: count }, () => [0, 0] as [number, number]);
  bars.forEach((series, order) => {
    for (let at = 0; at < count; at += 1) {
      if (series.values[at] === null || series.values[at] === undefined) continue;
      const value = share(series, at);
      const stack = rise[at] as [number, number];
      const from = stacked ? (value < 0 ? stack[0] : stack[1]) : 0;
      const to = from + value;
      if (stacked) stack[value < 0 ? 0 : 1] = to;
      const start = bandAt(at) + inset + (stacked ? 0 : order * thick);
      const [a, b] = [valueAt(from), valueAt(to)];
      const rect = across
        ? { x: Math.min(a, b), y: start, width: Math.abs(b - a), height: thick }
        : { x: start, y: Math.min(a, b), width: thick, height: Math.abs(b - a) };
      shapes.push(<rect fill={seriesColor(series, at)} key={`b${order}:${at}`} {...rect} />);
      const shown = series.labels?.[at];
      if (shown === null || shown === undefined) continue;
      labels.push(
        across
          ? {
              refs: [shown],
              x: stacked ? rect.x + rect.width / 2 : far ? rect.x - 3 : rect.x + rect.width + 3,
              y: rect.y + rect.height / 2,
              size: size * 0.9,
              anchor: stacked ? "middle" : far ? "end" : "start",
              base: "middle",
              ...(stacked ? { color: PAPER } : {}),
            }
          : {
              refs: [shown],
              x: rect.x + rect.width / 2,
              y: stacked
                ? rect.y + rect.height / 2
                : value < 0
                  ? rect.y + rect.height + 2
                  : rect.y - 2,
              size: size * 0.9,
              anchor: "middle",
              base: stacked ? "middle" : value < 0 ? "top" : "bottom",
              ...(stacked ? { color: PAPER } : {}),
            },
      );
    }
  });
  chart.series.forEach((series, order) => {
    if (series.line !== true) return;
    const points = series.values.flatMap((value, at) =>
      value === null || at >= count
        ? []
        : [
            across
              ? { x: valueAt(value), y: bandAt(at) + band / 2, at }
              : { x: bandAt(at) + band / 2, y: valueAt(value), at },
          ],
    );
    const color = seriesColor(series, -1);
    shapes.push(
      <polyline
        fill="none"
        key={`l${order}`}
        points={points.map((point) => `${point.x},${point.y}`).join(" ")}
        stroke={color}
        strokeLinejoin="round"
        strokeWidth={Math.max(1.5, size * 0.2)}
      />,
    );
    for (const point of points) {
      shapes.push(
        <circle
          cx={point.x}
          cy={point.y}
          fill={color}
          key={`p${order}:${point.at}`}
          r={Math.max(1.8, size * 0.28)}
        />,
      );
      const shown = series.labels?.[point.at];
      if (shown === null || shown === undefined) continue;
      labels.push({
        refs: [shown],
        x: point.x,
        y: point.y - size * 0.5,
        size: size * 0.9,
        anchor: "middle",
        base: "bottom",
      });
    }
  });
  // The line the bars stand on.
  const zero = valueAt(Math.max(low, Math.min(high, 0)));
  shapes.push(
    across ? (
      <line key="zero" stroke={FAINT} x1={zero} x2={zero} y1={plot.y} y2={plot.y + plot.height} />
    ) : (
      <line key="zero" stroke={FAINT} x1={plot.x} x2={plot.x + plot.width} y1={zero} y2={zero} />
    ),
  );
  chart.categories.forEach((ref, at) => {
    if (ref === null || at >= count) return;
    labels.push(
      across
        ? {
            refs: [ref],
            x: far ? plot.x + plot.width + size * 0.5 : plot.x - size * 0.5,
            y: bandAt(at) + band / 2,
            size,
            anchor: far ? "start" : "end",
            base: "middle",
            room: categoryRoom - size * 0.5,
          }
        : {
            refs: [ref],
            x: bandAt(at) + band / 2,
            y: plot.y + plot.height + size * 0.45,
            size,
            anchor: "middle",
            room: band - 2,
          },
    );
  });
  return { shapes, labels };
};

/** A circle cut into slices, with a hole for a doughnut. */
const drawCircle = (chart: DeidentifyOfficeChart, box: Box, size: number): Drawn => {
  const series = chart.series[0];
  const labels: Array<Placed> = [];
  if (series === undefined) return { shapes: null, labels };
  const total = series.values.reduce<number>((sum, value) => sum + Math.max(0, value ?? 0), 0);
  const radius = Math.max(4, Math.min(box.width, box.height) / 2 - size * 0.6);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const hole = radius * Math.max(0, Math.min(0.9, chart.hole ?? 0));
  const at = (angle: number, reach: number) =>
    [cx + Math.sin(angle) * reach, cy - Math.cos(angle) * reach] as const;
  const shapes: Array<ReactNode> = [];
  let turned = 0;
  series.values.forEach((value, index) => {
    const part = Math.max(0, value ?? 0) / (total || 1);
    if (part <= 0) return;
    const from = turned * Math.PI * 2;
    // A whole circle is one arc short of closing on itself.
    const to = Math.min(turned + part, turned + 0.9999) * Math.PI * 2;
    turned += part;
    const large = to - from > Math.PI ? 1 : 0;
    const [x1, y1] = at(from, radius);
    const [x2, y2] = at(to, radius);
    const [x3, y3] = at(to, hole);
    const [x4, y4] = at(from, hole);
    shapes.push(
      <path
        d={
          hole > 0
            ? `M${x1} ${y1}A${radius} ${radius} 0 ${large} 1 ${x2} ${y2}L${x3} ${y3}A${hole} ${hole} 0 ${large} 0 ${x4} ${y4}Z`
            : `M${cx} ${cy}L${x1} ${y1}A${radius} ${radius} 0 ${large} 1 ${x2} ${y2}Z`
        }
        fill={seriesColor(series, index)}
        key={index}
        stroke={PAPER}
        strokeWidth={Math.max(0.75, size * 0.1)}
      />,
    );
    const shown = series.labels?.[index];
    if (shown === null || shown === undefined || part < 0.04) return;
    const [x, y] = at((from + to) / 2, hole + (radius - hole) * (hole > 0 ? 0.5 : 0.62));
    labels.push({
      refs: [shown],
      x,
      y,
      size: size * 0.9,
      anchor: "middle",
      base: "middle",
      color: PAPER,
      bold: true,
    });
  });
  return { shapes, labels };
};

/** What the legend names: a chart's series, or the slices of a circle. */
const keysOf = (chart: DeidentifyOfficeChart): ReadonlyArray<{ ref: Ref; color: string }> =>
  chart.kind === "pie"
    ? chart.categories.flatMap((ref, index) => {
        const series = chart.series[0];
        return ref === null || series === undefined
          ? []
          : [{ ref, color: seriesColor(series, index) }];
      })
    : chart.series.flatMap((series) =>
        series.name === null ? [] : [{ ref: series.name, color: seriesColor(series, -1) }],
      );

/**
 * What is marked in the chart's part and drawn nowhere on it: a formula that names a sheet, a
 * point past the last one drawn. It is listed at the chart's foot, so no mark is out of sight.
 */
function Undrawn({
  chart,
  drawn,
}: {
  readonly chart: DeidentifyOfficeChart;
  readonly drawn: ReadonlyArray<Ref>;
}) {
  const marks = useOfficeMarks();
  const left = marks
    .spansOf(chart.part)
    .filter((span) => !drawn.some(([start, end]) => span.start < end && span.end > start));
  if (left.length === 0) return null;
  return (
    <span
      className="absolute inset-x-0 bottom-0 flex flex-wrap bg-white/90"
      data-office-undrawn={chart.part}
      style={{ fontSize: u(8), color: FAINT, columnGap: "0.6em", paddingInline: "0.4em" }}
    >
      {left.map((span) => (
        <OfficeText
          inline={{ type: "text", start: span.start, end: span.end, style: -1 }}
          key={span.start}
        />
      ))}
    </span>
  );
}

export function OfficeChart({
  chart,
  width,
  height,
  className,
  style,
}: {
  readonly chart: DeidentifyOfficeChart;
  /** The frame the file gives the chart, in points. */
  readonly width: number;
  readonly height: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const m = useMessages();
  const size = Math.max(6.5, Math.min(11, Math.min(width, height) / 22));
  const pad = size * 0.8;
  const labels: Array<Placed> = [];
  let top = pad;
  let bottom = height - pad;
  let left = pad;
  let right = width - pad;
  if (chart.title.length > 0) {
    labels.push({
      refs: chart.title,
      x: width / 2,
      y: top,
      size: size * 1.35,
      anchor: "middle",
      bold: true,
      room: width - pad * 2,
    });
    top += size * 2.3;
  }
  if (chart.kind === "other") {
    const kind = m(KIND_LABELS[chart.name] ?? CHART_LABEL);
    return (
      <span
        aria-label={kind}
        className={cn(
          "relative flex flex-col items-center justify-center overflow-hidden border border-paper-rule border-dashed bg-paper-tint text-paper-faint",
          className,
        )}
        data-office-chart="other"
        data-office-placeholder="chart"
        data-part={chart.part}
        dir="ltr"
        role="img"
        style={{ width: u(width), height: u(height), fontSize: u(11), gap: u(4), ...style }}
      >
        <OfficePart name={chart.part}>
          <span className="flex items-center" style={{ gap: u(4) }}>
            <ChartColumnIcon className="size-[1.4em] shrink-0" />
            <span>{kind}</span>
          </span>
          {chart.title.length === 0 ? null : (
            <bdi
              className="max-w-full truncate text-black"
              style={{ fontSize: u(12), paddingInline: "0.5em" }}
            >
              {chart.title.map(([start, end]) => (
                <OfficeText inline={{ type: "text", start, end, style: -1 }} key={start} />
              ))}
            </bdi>
          )}
          <Undrawn chart={chart} drawn={chart.title} />
        </OfficePart>
      </span>
    );
  }
  const keys = keysOf(chart);
  if (chart.legend !== undefined && keys.length > 0) {
    const widths = keys.map(({ ref }) => widthOf(ref[1] - ref[0], size) + size * 2.2);
    if (chart.legend === "top" || chart.legend === "bottom") {
      const total = widths.reduce((sum, each) => sum + each, 0);
      const y = chart.legend === "top" ? top : bottom - size * 1.3;
      // In a chart that runs from the right, so does its legend.
      let x =
        chart.reversed === true
          ? Math.min(width - pad, (width + total) / 2)
          : Math.max(pad, (width - total) / 2);
      keys.forEach(({ ref, color }, index) => {
        const room = widths[index] as number;
        if (chart.reversed === true) x -= room;
        labels.push({ refs: [ref], x, y, size, anchor: "start", swatch: color, room });
        if (chart.reversed !== true) x += room;
      });
      if (chart.legend === "top") top += size * 1.9;
      else bottom -= size * 1.9;
    } else {
      const room = Math.min(width * 0.32, Math.max(...widths));
      const x = chart.legend === "left" ? left : right - room;
      const from = (top + bottom) / 2 - (keys.length * size * 1.6) / 2;
      keys.forEach(({ ref, color }, index) => {
        labels.push({
          refs: [ref],
          x,
          y: Math.max(top, from) + index * size * 1.6,
          size,
          anchor: "start",
          swatch: color,
          room,
        });
      });
      if (chart.legend === "left") left += room + pad;
      else right -= room + pad;
    }
  }
  if (chart.kind === "bar") {
    const across = chart.horizontal === true;
    const far = chart.reversed === true;
    // The titles of the axes: one under the plot, one up the side the values are ruled on.
    const [under, beside] = across
      ? [chart.valueTitle, chart.categoryTitle]
      : [chart.categoryTitle, chart.valueTitle];
    if (under.length > 0) {
      bottom -= size * 1.5;
      labels.push({ refs: under, x: (left + right) / 2, y: bottom, size, anchor: "middle" });
    }
    if (beside.length > 0) {
      const x = far ? right - size * 0.7 : left + size * 0.7;
      labels.push({
        refs: beside,
        x,
        y: (top + bottom) / 2,
        size,
        anchor: "middle",
        upright: true,
      });
      if (far) right -= size * 1.6;
      else left += size * 1.6;
    }
  }
  const box = { x: left, y: top, width: Math.max(1, right - left), height: bottom - top };
  const drawn = chart.kind === "pie" ? drawCircle(chart, box, size) : drawAxes(chart, box, size);
  labels.push(...drawn.labels);
  return (
    <span
      className={cn("relative block overflow-hidden bg-white font-sans", className)}
      data-office-chart={chart.kind}
      data-part={chart.part}
      dir="ltr"
      style={{ width: u(width), height: u(height), ...style }}
    >
      <OfficePart name={chart.part}>
        <svg
          aria-hidden="true"
          className="absolute inset-0 size-full"
          preserveAspectRatio="none"
          viewBox={`0 0 ${width} ${height}`}
        >
          {drawn.shapes}
        </svg>
        {labels.map((label, index) => (
          <Words key={index} label={label} />
        ))}
        <Undrawn chart={chart} drawn={labels.flatMap((label) => label.refs)} />
      </OfficePart>
    </span>
  );
}
