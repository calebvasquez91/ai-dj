// node report.mjs <status> [note]
import { report } from "./app.mjs";

await report(process.argv[2], { note: process.argv[3] });
