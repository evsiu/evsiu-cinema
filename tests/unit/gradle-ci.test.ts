import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REFUSED = "> Could not HEAD 'https://repo.maven.apache.org/x.jar'. Received status code 429 from server: Too Many Requests";

/** Runs the script against a stand-in gradlew that prints `outputs[n]` on run n; an empty string is a run that passes. */
function run(outputs: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "gradle-ci-"));
  outputs.forEach((o, i) => writeFileSync(join(dir, `out${i + 1}`), o));
  writeFileSync(
    join(dir, "gradlew"),
    '#!/usr/bin/env bash\necho "$*" >> runs\nn=$(wc -l < runs | tr -d " ")\ncat "out$n"\n[ ! -s "out$n" ]\n',
    { mode: 0o755 },
  );
  const r = spawnSync("bash", [resolve("scripts/gradle-ci.sh"), join(dir, "log"), "--no-daemon", ":app:x"], {
    cwd: dir,
    env: { ...process.env, GRADLE_CI_WAITS: "0 0" },
  });
  return { status: r.status, runs: readFileSync(join(dir, "runs"), "utf8").trim().split("\n") };
}

describe("scripts/gradle-ci.sh", () => {
  it("tries again after a refused download, with the same arguments", () => {
    expect(run([REFUSED, ""])).toEqual({ status: 0, runs: ["--no-daemon :app:x", "--no-daemon :app:x"] });
  });
  it("never retries a compile error, even beside a refused download", () => {
    expect(run(["e: Foo.kt:1 Unresolved reference"])).toMatchObject({ status: 1, runs: { length: 1 } });
    expect(run([`${REFUSED}\ne: Foo.kt:1 Unresolved reference`])).toMatchObject({ status: 1, runs: { length: 1 } });
  });
  it("gives up, and fails, when every try is refused", () => {
    expect(run([REFUSED, REFUSED, REFUSED])).toMatchObject({ status: 1, runs: { length: 3 } });
  });
});
