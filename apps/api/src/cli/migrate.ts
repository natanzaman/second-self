import { closeDb } from "../db";
import { migrate } from "../db/migrate";
import { syncRulebooks } from "../domain/rulebooks";

// npm run migrate: bring the database schema up to date, then the rulebooks.

const applied = await migrate();
console.log(applied.length > 0 ? `Applied: ${applied.join(", ")}` : "Already up to date");
await syncRulebooks();
await closeDb();
