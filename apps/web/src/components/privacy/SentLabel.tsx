const STAND_IN = /(DOE_[A-Z][A-Z0-9]*_[A-HJ-NP-Z2-9]{5}|\[[A-Z][A-Z0-9]*_[A-HJ-NP-Z2-9]{5}\])/u;

/**
 * What the AI company is told a sealed file is called, drawn left to right and free to wrap
 * anywhere except inside a stand-in: `DOE_PERSON_` on one line and `K2M4P` on the next reads as
 * two things. Its own box, so a label broken across lines in a right-to-left sentence keeps each
 * piece's punctuation on the right side.
 */
export function SentLabel({ label }: { readonly label: string }) {
  return (
    <bdi dir="ltr" className="inline-block max-w-full font-mono wrap-anywhere">
      {label.split(STAND_IN).map((part, index) =>
        index % 2 === 1 ? (
          // The pieces keep their order: a label never changes while it is shown.
          // oxlint-disable-next-line react/no-array-index-key
          <span key={index} className="whitespace-nowrap">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </bdi>
  );
}
