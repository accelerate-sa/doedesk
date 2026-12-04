import type { FoundCategory } from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyFileRef,
  DeidentifyLayer,
  DeidentifyOfficeMedia,
  DeidentifyOfficeOutline,
  DeidentifyOfficePart,
} from "@t3tools/contracts";
import { type ReactNode, useState } from "react";

import type { DeidentifyClient } from "~/privacy/deidentifyClient";

import { hiddenCount } from "../deidentifyModel";
import { OfficeLayoutStore } from "./officeLayoutStore";
import { type OfficeMarkRange, OfficeMarkSurface, OfficeMarksProvider } from "./OfficeMarks";
import { OfficePagesView } from "./OfficePages";
import { OfficeSlidesView } from "./OfficeSlides";
import { placeOfText } from "./officeStyle";

/**
 * A Word document as its pages or a PowerPoint file as its slides, laid out as the file lays
 * them out. Mount it once for each state of a file (give it the file's revision as its `key`):
 * what it has fetched of the layout is true of that state only.
 */
export default function OfficeLayoutView({
  client,
  file,
  outline,
  parts,
  media,
  layer,
  view,
  slide,
  onSlide,
  selectedId,
  activeCategory,
  onSelect,
  onAction,
  onRemove,
  onMark,
  onOpenMedia,
  loose,
}: {
  readonly activeCategory: FoundCategory | null;
  readonly client: DeidentifyClient;
  readonly file: DeidentifyFileRef;
  readonly outline: DeidentifyOfficeOutline;
  readonly parts: ReadonlyArray<DeidentifyOfficePart>;
  readonly media: ReadonlyArray<DeidentifyOfficeMedia>;
  readonly layer: DeidentifyLayer;
  readonly view: "original" | "deidentified";
  /** The slide that is shown, counted from 1. */
  readonly slide: number;
  readonly onSlide: (slide: number) => void;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onAction: (id: string, action: DeidentifyAction) => void;
  readonly onRemove: (id: string) => void;
  readonly onMark: (range: OfficeMarkRange, action: DeidentifyAction, everywhere: boolean) => void;
  readonly onOpenMedia: (part: string) => void;
  /** Parts no page or slide shows, drawn after the last one. */
  readonly loose: ReactNode;
}) {
  const [store] = useState(() => new OfficeLayoutStore(client, file));
  const renderSurface = (children: ReactNode) => (
    <OfficeMarkSurface onAction={onAction} onMark={onMark} onRemove={onRemove} onSelect={onSelect}>
      {children}
    </OfficeMarkSurface>
  );
  const within = (children: ReactNode) => (
    <OfficeMarksProvider
      activeCategory={activeCategory}
      client={client}
      layer={layer}
      media={media}
      onOpenMedia={onOpenMedia}
      parts={parts}
      selectedId={selectedId}
      view={view}
    >
      {children}
    </OfficeMarksProvider>
  );
  if (outline.type === "slides") {
    return within(
      <OfficeSlidesView
        countOn={(part) =>
          hiddenCount(
            layer.items.filter((item) => item.target.type === "xml" && item.target.part === part),
          )
        }
        current={slide - 1}
        loose={loose}
        onCurrent={(index) => {
          onSelect(null);
          onSlide(index + 1);
        }}
        outline={outline}
        renderSurface={renderSurface}
        store={store}
      />,
    );
  }
  const selected = layer.items.find((item) => item.id === selectedId);
  const page =
    selected?.target.type === "xml"
      ? placeOfText(outline, selected.target.part, selected.target.start)
      : undefined;
  return within(
    <OfficePagesView
      loose={loose}
      outline={outline}
      renderSurface={renderSurface}
      revealPage={
        selected === undefined || page === undefined ? null : { itemId: selected.id, page }
      }
      store={store}
    />,
  );
}
