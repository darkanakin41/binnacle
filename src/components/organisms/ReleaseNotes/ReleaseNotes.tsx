import { useId, type ReactNode } from "react";
import { Button } from "../../atoms/Button/Button";
import { ExternalLink } from "../../atoms/ExternalLink/ExternalLink";
import type { Release } from "../../../changelog";
import "./ReleaseNotes.css";

type Props = {
  title: string;
  /** Newest first. */
  releases: Release[];
  /** Shows a Full changelog button that calls it. */
  onFullChangelog?: () => void;
};

/** The notes of each release, in the Markdown semantic-release writes: headings, bullets, bold and links. */
export function ReleaseNotes({ title, releases, onFullChangelog }: Props) {
  const id = useId();
  return (
    <section className="rn" aria-labelledby={id}>
      <div className="rn-head">
        <h1 id={id}>{title}</h1>
        {onFullChangelog && (
          <Button size="sm" onClick={onFullChangelog}>
            Full changelog
          </Button>
        )}
      </div>
      {releases.length === 0 && <p className="lead">This build has no release notes for these versions.</p>}
      {releases.map((release) => (
        <section key={release.version} className="rn-release" aria-labelledby={`${id}-${release.version}`}>
          <h2 id={`${id}-${release.version}`}>
            Version {release.version} <time dateTime={release.date}>{release.date}</time>
          </h2>
          <Notes markdown={release.notes} />
        </section>
      ))}
    </section>
  );
}

// Builds elements, never HTML, so the notes cannot inject markup.
function Notes({ markdown }: { markdown: string }) {
  const blocks: ReactNode[] = [];
  let items: ReactNode[] = [];
  const endList = () => {
    if (items.length > 0) blocks.push(<ul key={blocks.length}>{items}</ul>);
    items = [];
  };
  for (const line of markdown.split("\n")) {
    const item = /^[*-] (.*)/.exec(line);
    if (item) {
      items.push(<li key={items.length}>{inline(item[1])}</li>);
      continue;
    }
    endList();
    const heading = /^#{1,6} (.*)/.exec(line);
    if (heading) blocks.push(<h3 key={blocks.length}>{inline(heading[1])}</h3>);
    else if (line.trim()) blocks.push(<p key={blocks.length}>{inline(line)}</p>);
  }
  endList();
  return <>{blocks}</>;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/).map((part, i) => {
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    if (bold) return <strong key={i}>{bold[1]}</strong>;
    const link = /^\[(.+)\]\((https?:\/\/[^)]+)\)$/.exec(part);
    if (link) return <ExternalLink key={i} href={link[2]}>{link[1]}</ExternalLink>;
    return part;
  });
}
