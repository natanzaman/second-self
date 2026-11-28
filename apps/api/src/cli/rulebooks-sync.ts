import { closeDb, db } from "../db";
import { rulebookLabel, syncRulebooks } from "../domain/rulebooks";

// npm run rulebooks:sync: mirror rulebooks/ into the database and activate the
// newest version of each pass.

await syncRulebooks();
const active = await db().selectFrom("rulebooks").selectAll().where("active", "=", true).orderBy("pass").execute();
for (const rulebook of active) console.log(`${rulebookLabel(rulebook)} active`);
await closeDb();
