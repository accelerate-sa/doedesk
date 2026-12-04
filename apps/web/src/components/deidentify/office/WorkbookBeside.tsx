import type { FoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyLayer,
  DeidentifyLayerChange,
  DeidentifyOfficeChart,
  DeidentifyOfficePart,
} from "@t3tools/contracts";
import { T, useMessages } from "gt-react";

import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import { partRoleLabel } from "../deidentifyLabels";
import { hideEverywhere } from "../deidentifyModel";
import { OfficeChart } from "./OfficeChart";
import { OfficeMarkSurface, OfficeMarksProvider, OfficePart, OfficeText } from "./OfficeMarks";
import { FULL_SCALE } from "./officeStyle";

/** The size a workbook's chart is drawn at: a sheet says where its corners are, in cells. */
const CHART = { width: 460, height: 264 } as const;

/**
 * What a workbook holds beside its cells, under the sheet that is shown: the sheet's charts,
 * drawn, and every other part in which something was found or marked (a comment, a text box, a
 * sheet's name, a formula), as its text. All of it is marked the way a page of a document is.
 */
export default function WorkbookBeside({
  client,
  parts,
  charts,
  layer,
  view,
  selectedId,
  activeCategory,
  onSelect,
  onChanges,
}: {
  readonly activeCategory: FoundCategory | null;
  readonly client: DeidentifyClient;
  readonly parts: ReadonlyArray<DeidentifyOfficePart>;
  /** The charts of the sheet that is shown. */
  readonly charts: ReadonlyArray<DeidentifyOfficeChart>;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onChanges: (changes: ReadonlyArray<DeidentifyLayerChange>) => void;
}) {
  const m = useMessages();
  const marked = new Set(
    layer.items.flatMap((item) => (item.target.type === "xml" ? [item.target.part] : [])),
  );
  const drawn = new Set(charts.map((chart) => chart.part));
  const listed = parts.filter((part) => marked.has(part.name) && !drawn.has(part.name));
  if (charts.length === 0 && listed.length === 0) return null;

  const mark = (
    range: { readonly part: string; readonly start: number; readonly end: number },
    action: DeidentifyAction,
    everywhere: boolean,
  ) => {
    const text = parts.find((part) => part.name === range.part)?.text;
    if (text === undefined) return;
    const everyPlace = everywhere ? hideEverywhere(text, range, action) : null;
    onChanges([
      everyPlace ?? {
        type: "addItem",
        action,
        target: { type: "xml", part: range.part, start: range.start, end: range.end },
      },
    ]);
  };

  return (
    <OfficeMarksProvider
      activeCategory={activeCategory}
      client={client}
      layer={layer}
      media={[]}
      onOpenMedia={() => undefined}
      parts={parts}
      selectedId={selectedId}
      view={view}
    >
      <OfficeMarkSurface
        className="flex flex-col gap-3 p-4"
        onAction={(id, action) => onChanges([{ type: "setItemAction", id, action }])}
        onMark={mark}
        onRemove={(id) => onChanges([{ type: "removeItem", id }])}
        onSelect={onSelect}
      >
        {charts.length === 0 ? null : (
          <div className="flex flex-wrap gap-3" style={{ ["--u" as string]: `${FULL_SCALE}px` }}>
            {charts.map((chart) => (
              <OfficeChart
                chart={chart}
                className="shadow-sm ring-1 ring-black/10"
                height={CHART.height}
                key={chart.part}
                width={CHART.width}
              />
            ))}
          </div>
        )}
        {listed.length === 0 ? null : (
          <div className="flex max-w-3xl flex-col gap-3">
            <h3 className="text-muted-foreground text-xs">
              <T>Also in this file</T>
            </h3>
            {listed.map((part) => (
              <section
                className="rounded-lg border bg-background p-4 shadow-sm"
                data-part={part.name}
                key={part.name}
              >
                <h4 className="mb-1 text-muted-foreground text-xs">
                  {partRoleLabel(part.role, m) ?? part.name.slice(part.name.lastIndexOf("/") + 1)}
                </h4>
                <p className="m-0 whitespace-pre-wrap break-words text-sm leading-6" dir="auto">
                  <OfficePart name={part.name}>
                    <OfficeText
                      inline={{ type: "text", start: 0, end: part.text.length, style: -1 }}
                    />
                  </OfficePart>
                </p>
              </section>
            ))}
          </div>
        )}
      </OfficeMarkSurface>
    </OfficeMarksProvider>
  );
}
