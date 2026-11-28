import type {
  DeidentifyOfficeBlock,
  DeidentifyOfficeBox,
  DeidentifyOfficeInline,
  DeidentifyOfficeParagraph,
  DeidentifyOfficeTable,
} from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";
import { ImageIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { LtrRun } from "~/components/LtrRun";
import { cn } from "~/lib/utils";

import { hiddenCount } from "../deidentifyModel";
import { OfficeChart } from "./OfficeChart";
import {
  OfficePart,
  OfficeText,
  useInlineRuns,
  useOfficeMarks,
  useOfficePicture,
  useOfficeStyle,
  useParagraphShown,
} from "./OfficeMarks";
import { borderCss, colorOf, edgesCss, textStyleCss, u } from "./officeStyle";

const PICTURE_LABELS = {
  chart: msg("Chart", { $context: "a chart inside a document, shown as a box" }),
  diagram: msg("Diagram", { $context: "a diagram inside a document, shown as a box" }),
  object: msg("Embedded object", { $context: "a file embedded inside a document" }),
  picture: msg("Picture", { $context: "a picture inside a document that cannot be shown" }),
} as const;

/**
 * A picture where it stands in the file. It opens on the canvas a PDF page opens on, where what
 * was found in it can be chosen and boxes drawn. One that cannot be drawn is a box of its size
 * that says what it is.
 */
export function OfficePicture({
  media,
  label,
  className,
  style,
}: {
  readonly media: string | null;
  readonly label?: "chart" | "diagram" | "object" | undefined;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const marks = useOfficeMarks();
  const m = useMessages();
  const entry = media === null ? undefined : marks.mediaOf(media);
  const drawable = entry !== undefined && entry.size !== null;
  const address = useOfficePicture(media);
  // On a small picture of a slide the picture is drawn and nothing can be done to it.
  if (drawable && !marks.interactive) {
    return (
      <span
        className={cn("inline-block overflow-hidden bg-paper-tint align-bottom", className)}
        data-media={entry.part}
        style={style}
      >
        {address === null ? null : (
          <img alt="" className="size-full object-fill" draggable={false} src={address} />
        )}
      </span>
    );
  }
  if (!drawable || entry === undefined) {
    const name = m(PICTURE_LABELS[label ?? "picture"]);
    return (
      <span
        aria-label={name}
        className={cn(
          "inline-flex items-center justify-center overflow-hidden border border-paper-rule border-dashed bg-paper-tint align-bottom text-paper-faint",
          className,
        )}
        data-office-placeholder={label ?? "picture"}
        role="img"
        style={{ fontSize: u(11), gap: u(4), ...style }}
      >
        <ImageIcon className="size-[1.4em] shrink-0" />
        {marks.interactive && label !== undefined ? <span className="truncate">{name}</span> : null}
      </span>
    );
  }
  const count = hiddenCount(
    marks.layer.items.filter(
      (item) => item.target.type === "media" && item.target.part === entry.part,
    ),
  );
  return (
    <button
      aria-label={entry.name}
      className={cn(
        "relative inline-block cursor-zoom-in overflow-hidden bg-paper-tint align-bottom outline-none focus-visible:ring-2 focus-visible:ring-paper-focus focus-visible:ring-inset",
        className,
      )}
      data-media={entry.part}
      onClick={() => marks.onOpenMedia(entry.part)}
      style={style}
      type="button"
    >
      {address === null ? null : (
        <img alt="" className="size-full object-fill" draggable={false} src={address} />
      )}
      {count > 0 ? (
        <span className="absolute end-1 top-1 rounded-full bg-paper-mark px-1.5 font-medium font-sans text-black text-xs tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}

function Inline({ inline }: { readonly inline: DeidentifyOfficeInline }) {
  const style = useOfficeStyle("style" in inline ? inline.style : -1);
  switch (inline.type) {
    case "text":
      return <OfficeText inline={inline} />;
    case "static":
      return <span style={textStyleCss(style)}>{inline.text}</span>;
    case "break":
      return <br />;
    case "tab":
      return "\t";
    case "picture":
      return (
        <OfficePicture
          label={inline.label}
          media={inline.media}
          style={{ width: u(inline.width), height: u(inline.height), maxWidth: "100%" }}
        />
      );
    case "chart":
      return (
        <OfficeChart
          chart={inline.chart}
          className="inline-block max-w-full align-bottom indent-0"
          height={inline.height}
          width={inline.width}
        />
      );
  }
}

/** What a paragraph holds, cut where a tab stands: a letterhead's left, middle and right. */
const cutAtTabs = (
  inlines: ReadonlyArray<DeidentifyOfficeInline>,
): ReadonlyArray<ReadonlyArray<DeidentifyOfficeInline>> => {
  const groups: Array<Array<DeidentifyOfficeInline>> = [[]];
  for (const inline of inlines) {
    if (inline.type === "tab" && groups.length < 3) groups.push([]);
    else (groups.at(-1) as Array<DeidentifyOfficeInline>).push(inline);
  }
  return groups;
};

const SPREAD_ALIGN = ["text-start", "text-center", "text-end"] as const;

/* oxlint-disable react/no-array-index-key -- A laid-out piece never changes: its blocks and inlines keep their order. */
function Inlines({
  list,
  rightToLeft,
}: {
  readonly list: ReadonlyArray<DeidentifyOfficeInline>;
  readonly rightToLeft: boolean;
}) {
  return useInlineRuns(list, rightToLeft).map((group, groupIndex) => {
    const drawn = group.inlines.map((inline, index) => (
      <Inline inline={inline} key={`${groupIndex}:${index}`} />
    ));
    return group.run === null ? (
      drawn
    ) : (
      <LtrRun key={groupIndex} run={group.run}>
        {drawn}
      </LtrRun>
    );
  });
}

export function OfficeParagraph({ block }: { readonly block: DeidentifyOfficeParagraph }) {
  const own = useOfficeStyle(block.style);
  const markerStyle = useOfficeStyle(block.marker?.style ?? -1);
  const shown = useParagraphShown(block.inlines);
  const first = block.indent?.first ?? 0;
  const inlines = (list: ReadonlyArray<DeidentifyOfficeInline>): ReactNode => (
    <Inlines list={list} rightToLeft={block.rtl === true} />
  );
  // Two tabs with nothing between them push the rest to the far edge: two groups, not three.
  const cut = block.spread === true ? cutAtTabs(block.inlines) : null;
  const groups =
    cut !== null && cut.length === 3 && cut[1]?.length === 0 ? [cut[0] ?? [], cut[2] ?? []] : cut;
  const { color: _ink, backgroundColor: _ground, ...face } = textStyleCss(own);
  if (!shown) return null;
  return (
    <p
      className={cn(
        "m-0 min-h-[1lh] whitespace-pre-wrap break-words",
        groups !== null && "flex items-end justify-between",
      )}
      dir={block.rtl === true ? "rtl" : "ltr"}
      style={{
        ...face,
        textAlign: block.align ?? "start",
        marginTop: block.before === undefined ? undefined : u(block.before),
        marginBottom: block.after === undefined ? undefined : u(block.after),
        paddingInlineStart: block.indent === undefined ? undefined : u(block.indent.start),
        paddingInlineEnd: block.indent === undefined ? undefined : u(block.indent.end),
        textIndent: first === 0 || groups !== null ? undefined : u(first),
        lineHeight: block.lineExact === undefined ? (block.line ?? 1) * 1.2 : u(block.lineExact),
        backgroundColor: colorOf(block.fill),
        tabSize: u(36),
        columnGap: groups === null ? undefined : u(12),
        ...edgesCss(block.borders),
      }}
    >
      {block.marker === undefined ? null : (
        <span
          className="inline-block select-none indent-0"
          style={{
            ...textStyleCss(markerStyle),
            minWidth: first < 0 ? u(-first) : undefined,
            paddingInlineEnd: first < 0 ? undefined : "0.4em",
          }}
        >
          {block.marker.text}
        </span>
      )}
      {groups === null
        ? inlines(block.inlines)
        : groups.map((group, index) => (
            <span
              className={cn(
                "min-w-0",
                // Of three, the middle is as wide as it needs and the ends share what is left,
                // so it stands in the middle. Of two, each is as wide as it needs.
                groups.length === 3 ? (index === 1 ? "shrink-0" : "flex-1 basis-0") : "",
                SPREAD_ALIGN[groups.length === 2 && index === 1 ? 2 : index],
              )}
              key={index}
            >
              {inlines(group)}
            </span>
          ))}
    </p>
  );
}

export function OfficeTable({
  block,
  fill = false,
}: {
  readonly block: DeidentifyOfficeTable;
  /** A slide's table takes the whole of its frame. */
  readonly fill?: boolean;
}) {
  const width = block.columns.reduce((sum, column) => sum + column, 0);
  return (
    <table
      className="max-w-full table-fixed border-collapse"
      data-slot="deidentify-office-table"
      dir={block.rtl === true ? "rtl" : "ltr"}
      style={{
        width: fill ? "100%" : u(width),
        marginInlineStart:
          block.align === undefined
            ? block.indent === undefined
              ? undefined
              : u(block.indent)
            : "auto",
        marginInlineEnd: block.align === "center" ? "auto" : undefined,
      }}
    >
      <colgroup>
        {block.columns.map((column, index) => (
          <col key={index} style={{ width: `${(column / width) * 100}%` }} />
        ))}
      </colgroup>
      <tbody>
        {block.rows.map((row, rowIndex) => (
          <tr
            key={rowIndex}
            style={{ height: row.height === undefined ? undefined : u(row.height) }}
          >
            {row.cells.map((cell, cellIndex) => (
              <td
                colSpan={cell.span}
                key={cellIndex}
                rowSpan={cell.rowSpan}
                style={{
                  backgroundColor: colorOf(cell.fill),
                  verticalAlign: cell.valign ?? "top",
                  padding: cell.padding === undefined ? undefined : cell.padding.map(u).join(" "),
                  ...edgesCss(cell.borders),
                }}
              >
                <OfficeBlocks blocks={cell.blocks} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OfficeBox({ block }: { readonly block: DeidentifyOfficeBox }) {
  const blocks = <OfficeBlocks blocks={block.blocks} />;
  return (
    <div
      className="max-w-full"
      data-part={block.part}
      style={{
        width: block.width === undefined ? undefined : u(block.width),
        padding: `${u(3.6)} ${u(7.2)}`,
        marginBlock: u(4),
        backgroundColor: colorOf(block.fill),
        border: borderCss(block.border),
      }}
    >
      {block.part === undefined ? blocks : <OfficePart name={block.part}>{blocks}</OfficePart>}
    </div>
  );
}

export function OfficeBlocks({
  blocks,
}: {
  readonly blocks: ReadonlyArray<DeidentifyOfficeBlock>;
}) {
  return blocks.map((block, index) =>
    block.type === "paragraph" ? (
      <OfficeParagraph block={block} key={index} />
    ) : block.type === "table" ? (
      <OfficeTable block={block} key={index} />
    ) : (
      <OfficeBox block={block} key={index} />
    ),
  );
}
