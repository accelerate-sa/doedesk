import type { DetectedEntity } from "./fixedFormats.ts";
import { isProfileKind } from "./placeholders.ts";

const specificity = (kind: DetectedEntity["kind"]): number => {
  switch (kind) {
    case "IBAN":
    case "URL":
    case "EMAIL":
    case "DATE":
      return 5;
    case "ACCOUNT":
    case "DEED":
    case "PARCEL":
      return 4;
    case "CASE":
      return 3;
    case "OTHER":
      return 0;
    case "ID":
      return 1;
    default:
      return 2;
  }
};

/** Keep the union, not just the longest match. Crossed spans must not leak either end. */
export const resolveOverlaps = (
  entities: ReadonlyArray<DetectedEntity>,
): ReadonlyArray<DetectedEntity> => {
  const sorted = entities.toSorted(
    (left, right) =>
      left.start - right.start ||
      right.end - left.end ||
      specificity(right.kind) - specificity(left.kind),
  );
  const kept: Array<DetectedEntity> = [];
  for (const entity of sorted) {
    const last = kept.at(-1);
    if (!last || last.end <= entity.start) kept.push(entity);
    else if (
      last.kind === "TERM" ||
      entity.kind === "TERM" ||
      ((last.kind === "DAY" || last.kind === "BAND") && !isProfileKind(entity.kind)) ||
      ((entity.kind === "DAY" || entity.kind === "BAND") && !isProfileKind(last.kind))
    ) {
      // A private term or a conflict with a direct value never gets a revealing hint.
      kept[kept.length - 1] = {
        start: last.start,
        end: Math.max(last.end, entity.end),
        kind: "TERM",
      };
    } else if (entity.end > last.end) {
      kept[kept.length - 1] = {
        start: last.start,
        end: entity.end,
        kind: specificity(last.kind) >= specificity(entity.kind) ? last.kind : entity.kind,
      };
    }
  }
  return kept;
};
