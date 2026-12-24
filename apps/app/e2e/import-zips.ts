// Writes the two made-up exports import.cjs uploads, with the zip writer the API's tests use.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appleZip, dayOneEntry, dayOneZip } from "../../api/test/support/import-zips";

const [out, media] = process.argv.slice(2) as [string, string];
const photo = readFileSync(path.join(media, "page.jpg"));
const voice = readFileSync(path.join(media, "walk.wav"));
const id = (n: number) => n.toString(16).toUpperCase().padStart(32, "0");

const days = Array.from({ length: 40 }, (_, n) =>
  dayOneEntry({ uuid: id(n + 10), creationDate: new Date(Date.UTC(2017 + (n % 3), n % 12, 1 + (n % 27), 19)).toISOString().replace(".000", ""), text: `Evening ${n + 1}. Walked home the long way past the harbour.` }),
);
writeFileSync(
  path.join(out, "day-one.zip"),
  dayOneZip(
    {
      Journal: [
        dayOneEntry({ uuid: id(1), creationDate: "2018-07-14T19:05:00Z", timeZone: "Europe/Lisbon", text: "# First swim of the year\n\nThe water was cold and *very* clear.\n\n![](dayone-moment://P1)\n\nMarta stayed on the sand.", tags: ["sea"], starred: true, photos: [{ identifier: "P1", md5: "a".repeat(32), type: "jpeg", orderInEntry: 0 }] }),
        dayOneEntry({ uuid: id(2), creationDate: "2018-07-15T08:00:00Z", text: "A note to self.", audios: [{ identifier: "A1", md5: "b".repeat(32), format: "wav" }] }),
        ...days,
      ],
    },
    { [`photos/${"a".repeat(32)}.jpeg`]: photo, [`audios/${"b".repeat(32)}.wav`]: voice },
  ),
);
writeFileSync(
  path.join(out, "apple.zip"),
  appleZip(
    [
      { file: "2024-08-28.html", header: "Wednesday, August 28, 2024", title: "Rain at last", paragraphs: ["It rained all morning.", "Then the garden smelled of it."], show: ["garden.jpg"] },
      { file: "2024-08-30.html", header: "Friday, August 30, 2024", paragraphs: ["Quiet day."] },
      { file: "undated.html", header: "", paragraphs: ["No day on this one."] },
    ],
    { "garden.jpg": photo },
  ),
);
