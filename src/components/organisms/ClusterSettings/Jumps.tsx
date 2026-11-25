import { useEffect, useState } from "react";

type Props = {
  /** Each section by the id of its heading. */
  sections: { id: string; label: string }[];
};

const sectionOf = (id: string) => document.getElementById(id)?.closest("section, details");

/** Jumps to each section of the page, and marks the one the reader is in: the last whose top has scrolled past. */
export function Jumps({ sections }: Props) {
  const [current, setCurrent] = useState(sections[0].id);
  const ids = sections.map(({ id }) => id).join(" ");

  useEffect(() => {
    // Scroll events do not bubble, so the capture finds whichever scroller holds the page, Settings' pane or Storybook's document.
    const onScroll = (event: Event) => {
      const scroller = event.target instanceof Document ? event.target.scrollingElement : event.target;
      const first = sectionOf(sections[0].id);
      if (!(scroller instanceof Element) || !first || !scroller.contains(first)) return;
      const line = (event.target instanceof Document ? 0 : scroller.getBoundingClientRect().top) + 1;
      const tops = sections.map(({ id }) => ({ id, top: sectionOf(id)?.getBoundingClientRect().top ?? Infinity }));
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      setCurrent((was) => {
        // The last sections never reach the top: at the end, keep the one jumped to while its top shows, else mark the last.
        if (atEnd) return (tops.find(({ id }) => id === was)?.top ?? -Infinity) >= line - 2 ? was : tops[tops.length - 1].id;
        const passed = tops.filter(({ top }) => top <= line);
        return (passed.length > 0 ? passed[passed.length - 1] : tops[0]).id;
      });
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, [ids]);

  const jump = (id: string) => {
    const section = sectionOf(id);
    if (section instanceof HTMLDetailsElement) section.open = true;
    section?.scrollIntoView({ block: "start" });
    section?.querySelector<HTMLElement>("summary, input, select, textarea, button")?.focus({ preventScroll: true });
    setCurrent(id);
  };

  return (
    <nav className="jumps" aria-label="Sections">
      {sections.map(({ id, label }) => (
        <button key={id} type="button" aria-current={id === current ? "location" : undefined} onClick={() => jump(id)}>
          {label}
        </button>
      ))}
    </nav>
  );
}
