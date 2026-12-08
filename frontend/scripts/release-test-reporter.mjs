import { relative, sep } from "node:path";

export default async function* releaseTestReporter(events) {
  for await (const { type, data } of events) {
    if (type === "test:pass" || type === "test:fail") {
      yield JSON.stringify({
        type,
        file: data.file && relative(process.cwd(), data.file).split(sep).join("/"),
        line: data.line,
        column: data.column,
        title: data.name,
        number: data.testNumber,
        nesting: data.nesting,
        suite: data.details.type === "suite",
        durationSeconds: data.details.duration_ms / 1000,
        skip: data.skip,
        todo: data.todo,
        error: data.details.error?.stack,
      }) + "\n";
    } else if (type === "test:summary" && data.file === undefined) {
      yield JSON.stringify({ type, ...data }) + "\n";
    }
  }
}
