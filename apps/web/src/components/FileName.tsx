import { fileNameParts } from "~/lib/fileNameText";

/**
 * A file's name inside a row, a chip or a title. A name that starts in a right-to-left script
 * reads right to left with its type after it, never in front; any other name is one
 * left-to-right unit. The element around it keeps the interface's direction: no `dir="auto"`.
 */
export function FileName({ name }: { readonly name: string }) {
  const { stem, type } = fileNameParts(name);
  if (type === null) return <bdi dir="ltr">{name}</bdi>;
  return (
    <>
      <bdi dir="rtl">{stem}</bdi>
      <bdi dir="ltr">{type}</bdi>
    </>
  );
}
