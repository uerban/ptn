import { useState } from "react";
import { usePresentationText, type PresentationStringKey } from "../../i18n/presentationStrings.ts";
import type { Coverage, CoverageLine, CoverageMode } from "../../services/coverage.ts";

const ALL_OF_MODE: Record<CoverageMode, PresentationStringKey> = {
  BUS: "coverage.allMode.BUS",
  TROLLEYBUS: "coverage.allMode.TROLLEYBUS",
  TRAM: "coverage.allMode.TRAM",
  METRO: "coverage.allMode.METRO",
  RAIL: "coverage.allMode.RAIL",
  FERRY: "coverage.allMode.FERRY",
  OTHER: "coverage.allMode.OTHER",
};

/** Chips shown before "+N more". */
export const MAX_CHIPS = 6;

/**
 * What a notice covers, in words where words are shorter ("All lines",
 * "All buses except 3G, 17") and as line buttons otherwise: each opens the
 * line on the map. Past {@link MAX_CHIPS} lines, "+N more" shows the rest.
 */
export function NoticeCoverage({ coverage, onLine }: {
  coverage: Coverage;
  onLine: (line: CoverageLine) => void;
}) {
  const text = usePresentationText();
  const [expanded, setExpanded] = useState(false);
  if (coverage.kind === "all") {
    return <p data-testid="notice-coverage" className="m-0 text-xs text-fg-secondary">{text("coverage.allLines")}</p>;
  }
  const words: string[] = [];
  const lines: CoverageLine[] = [];
  for (const part of coverage.modes) {
    if (part.kind === "all") words.push(text(ALL_OF_MODE[part.mode]));
    else if (part.kind === "except") {
      words.push(text("coverage.except", {
        all: text(ALL_OF_MODE[part.mode]),
        lines: part.except.map((l) => l.shortName).join(", "),
      }));
    } else lines.push(...part.lines);
  }
  const shown = expanded || lines.length <= MAX_CHIPS ? lines : lines.slice(0, MAX_CHIPS);
  const hidden = lines.length - shown.length;
  return (
    <div data-testid="notice-coverage" className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-secondary">
      {words.length > 0 && <span>{words.join("; ")}</span>}
      {shown.length > 0 && (
        <ul aria-label={text("coverage.lines")} className="list-none m-0 p-0 contents">
          {shown.map((line) => (
            <li key={line.id}>
              <button
                type="button"
                data-testid="notice-line"
                onClick={() => onLine(line)}
                aria-label={text("coverage.showLine", { line: line.shortName })}
                className="min-h-11 min-w-11 px-2.5 rounded-lg border border-divider bg-surface-overlay text-sm font-semibold text-fg"
              >
                {line.shortName}
              </button>
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <button
          type="button"
          data-testid="notice-lines-more"
          onClick={() => setExpanded(true)}
          className="min-h-11 px-2 text-sm underline"
        >
          {text("coverage.more", { count: String(hidden) })}
        </button>
      )}
    </div>
  );
}
