import { writeFileSync } from "node:fs";
import { runEvals, formatEvalReport } from "../src/lib/evals";

const report = await runEvals();
console.log(formatEvalReport(report));

if (process.argv.includes("--out")) {
  writeFileSync("eval-report.md", formatEvalReport(report));
}

if (!report.passedAll) {
  process.exit(1);
}
