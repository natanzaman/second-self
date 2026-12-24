import { PLACES } from "../../lib/quickJump";
import { useTheme } from "../../theme";
import { Dialog, face } from "./Dialog";

/** Every key there is, opened with "?". */
export function KeysSheet({ onClose }: { onClose(): void }) {
  const theme = useTheme();
  const { colors, radius } = theme;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const rows: { keys: string[]; does: string }[] = [
    { keys: [mac ? "Cmd" : "Ctrl", "K"], does: "Go to anything" },
    { keys: ["/"], does: "Search" },
    { keys: ["N"], does: "New entry" },
    { keys: ["?"], does: "This list" },
    ...PLACES.flatMap((place) => (place.go ? [{ keys: ["G", place.go.toUpperCase()], does: place.label }] : [])),
  ];

  return (
    <Dialog label="Keys" testID="keys-sheet" onClose={onClose}>
      {/* The button lies inside what scrolls, so the arrow keys scroll it. */}
      <div style={{ overflowY: "auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 20px", borderBottom: `1px solid ${colors.line}` }}>
        <h2 style={{ ...face(theme, "lead", "bold"), fontWeight: "normal", margin: 0 }}>Keys</h2>
        <button
          type="button"
          data-first
          data-testid="keys-close"
          onClick={onClose}
          style={{ ...face(theme, "body", "semibold"), minHeight: 40, padding: "0 16px", color: colors.ink, backgroundColor: "transparent", border: `1.5px solid ${colors.line}`, borderRadius: radius.button, cursor: "pointer" }}
        >
          Close
        </button>
      </div>
      <dl style={{ margin: 0, padding: "10px 20px 16px", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", columnGap: 28 }}>
        {rows.map((row) => (
          <div key={row.keys.join(" ")} style={{ display: "flex", flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "6px 0" }}>
            <dt style={{ display: "flex", gap: 4 }}>
              {row.keys.map((key) => (
                <kbd key={key} style={{ ...face(theme, "small", "semibold"), minWidth: 14, padding: "1px 7px", textAlign: "center", color: colors.ink, backgroundColor: colors.paper, border: `1px solid ${colors.line}`, borderRadius: 5 }}>
                  {key}
                </kbd>
              ))}
            </dt>
            <dd style={{ ...face(theme, "body"), margin: 0 }}>{row.does}</dd>
          </div>
        ))}
      </dl>
      </div>
    </Dialog>
  );
}
