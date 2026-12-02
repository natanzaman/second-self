// Checks the colours of every look as data, with no browser: the contrast
// pairs the README lists, and that the colours that mean one thing only
// (recording red, the unsure-word marker) are not reused for anything else.
// Run on its own (`node apps/app/e2e/looks-data.cjs`) or by looks.cjs at its start.
const path = require("node:path");

async function checkLookData() {
  const { LOOKS, originalDark, contrast, focusRing, statusBarStyle } = await import(path.join(__dirname, "../src/looks.ts"));
  const looks = [...LOOKS, originalDark];
  const failures = [];
  const at = (look, what, ratio, min) => ratio < min && failures.push(`${look.id}${look.dark ? " (dark)" : ""}: ${what} ${ratio.toFixed(2)} < ${min}`);
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();

  for (const look of looks) {
    const c = look.colors;
    for (const surface of ["paper", "paperRaised"]) {
      at(look, `ink on ${surface}`, contrast(c.ink, c[surface]), 4.5);
      at(look, `inkSoft on ${surface}`, contrast(c.inkSoft, c[surface]), 4.5);
      at(look, `ok on ${surface}`, contrast(c.ok, c[surface]), 4.5);
      at(look, `alert on ${surface}`, contrast(c.alert ?? "#ffffff", c[surface]), 4.5);
    }
    at(look, "onAccent on accent", contrast(c.onAccent, c.accent), 4.5);
    at(look, "markerInk on marker", contrast(c.markerInk, c.marker), 4.5);
    at(look, "record on paper", contrast(c.record, c.paper), 3);
    // A focused field turns its border from line to ink: the change must show.
    at(look, "focused border (ink) against unfocused (line)", contrast(c.ink, c.line), 3);
    if (same(c.accent, c.marker)) failures.push(`${look.id}: accent is the marker colour`);
    if (same(c.accent, c.record)) failures.push(`${look.id}: accent is the recording colour`);
    if (c.cover) {
      at(look, "onCover on cover", contrast(c.onCover, c.cover), 4.5);
      at(look, "focus ring on cover", contrast(focusRing(look, true), c.cover), 3);
    }
    at(look, "focus ring on paper", contrast(focusRing(look, false), c.paper), 3);
    // The status bar's text sits on the paper, except where a skin's cover band is drawn behind it.
    const paperStyle = look.dark ? "light" : "dark";
    if (statusBarStyle(look, false) !== paperStyle) failures.push(`${look.id}: status bar without the cover band is ${statusBarStyle(look, false)}, not ${paperStyle}`);
    const barOn = (style) => (style === "light" ? "#ffffff" : "#000000");
    if (c.cover) at(look, "status bar text on the cover band", contrast(barOn(statusBarStyle(look, true)), c.cover), 4.5);
  }
  // A new phone shows the splash, then the default look: the splash is on the default look's paper, light or dark.
  const { DEFAULT_LOOK, findLook } = await import(path.join(__dirname, "../src/looks.ts"));
  const config = require("node:fs").readFileSync(path.join(__dirname, "../app.config.ts"), "utf8");
  const splash = config.slice(config.indexOf('"expo-splash-screen"'), config.indexOf("]", config.indexOf('"expo-splash-screen"')));
  const backgrounds = [...splash.matchAll(/backgroundColor: "(#[0-9a-fA-F]{6})"/g)].map((match) => match[1]);
  const paper = findLook(DEFAULT_LOOK).colors.paper;
  if (backgrounds.length === 0 || !backgrounds.every((colour) => same(colour, paper))) failures.push(`splash screen backgrounds ${JSON.stringify(backgrounds)} are not the default look's paper ${paper}`);
  return failures;
}

module.exports = { checkLookData };

if (require.main === module) {
  checkLookData().then(
    (failures) => {
      for (const failure of failures) console.log("✗", failure);
      console.log(failures.length === 0 ? "✓ every look's colours pass" : `\n${failures.length} colour check(s) failed`);
      process.exit(failures.length === 0 ? 0 : 1);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
