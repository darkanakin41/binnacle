import "./MiddleCut.css";

/** How many characters at the end always show: enough for the suffix that tells two replicas apart. */
const END = 6;

/** A name on one line. Where it does not fit, it is cut before its last characters; its tooltip and screen readers have it whole. */
export function MiddleCut({ text }: { text: string }) {
  return (
    <span className="midcut" title={text}>
      <span className="sr">{text}</span>
      {/* The parts are generated content, so the page holds the name once, in one piece. */}
      <span className="midcut-start" aria-hidden="true" data-text={text.slice(0, -END)} />
      <span className="midcut-end" aria-hidden="true" data-text={text.slice(-END)} />
    </span>
  );
}
