import { fileNameParts } from "~/lib/fileNameText";

/**
 * A file's name inside a row, a chip or a title. A name that starts in a right-to-left script
 * reads right to left with its type after it, never in front, and the type's dot between the
 * two whichever way the row runs. Any other name is one left-to-right unit. The element around
 * it keeps the interface's direction: no `dir="auto"`.
 */
export function FileName({ name }: { readonly name: string }) {
  const { stem, type } = fileNameParts(name);
  if (type === null) return <bdi dir="ltr">{name}</bdi>;
  return (
    <>
      <bdi dir="rtl">{stem}</bdi>
      {type === "" ? null : "."}
      <bdi dir="ltr">{type.slice(1)}</bdi>
    </>
  );
}
