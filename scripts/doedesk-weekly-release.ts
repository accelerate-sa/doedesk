#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { git, gitLines } from "./check-changed.ts";

const calendarTag = /^v(\d{4})\.([1-9]|1[0-2])\.(0|[1-9]\d*)$/;
const latestRelease = Schema.Struct({
  tag_name: Schema.String.check(Schema.isPattern(calendarTag)),
  published_at: Schema.DateTimeUtcFromString,
  draft: Schema.Literal(false),
  prerelease: Schema.Literal(false),
});

const riyadh = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Riyadh",
  weekday: "short",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
});

function localTime(epoch: number) {
  const parts = Object.fromEntries(riyadh.formatToParts(epoch).map((p) => [p.type, p.value]));
  const month = Number(parts.year) * 100 + Number(parts.month);
  return {
    month,
    date: month * 100 + Number(parts.day),
    weekday: parts.weekday,
    hour: Number(parts.hour),
  };
}

class ReleaseBlocked extends Schema.TaggedError<ReleaseBlocked>()("ReleaseBlocked", {
  message: Schema.String,
}) {}

const tagNumber = (tag: string) => {
  const [, year, month, counter] = calendarTag.exec(tag)!;
  return { month: Number(year) * 100 + Number(month), counter: Number(counter) };
};

// The scheduler starts the review, not publication. A late wake must not release midweek.
export const planWeeklyRelease = Effect.fn("doedesk.planWeeklyRelease")(function* (
  latest: typeof latestRelease.Type,
  now: number,
  tags: ReadonlyArray<string>,
  changed: ReadonlyArray<string>,
) {
  const slot = localTime(now);
  if (slot.weekday !== "Sun" || slot.hour !== 22) {
    return { action: "skip", reason: "Outside the Sunday 22:00 Riyadh start window." };
  }
  const last = tagNumber(latest.tag_name);
  if (latest.published_at.epochMilliseconds > now || last.month > slot.month) {
    return yield* new ReleaseBlocked({ message: "Latest release is in the future." });
  }
  if (localTime(latest.published_at.epochMilliseconds).date === slot.date) {
    return { action: "skip", reason: "A release already went out this Sunday." };
  }
  for (const tag of tags.filter((name) => calendarTag.test(name))) {
    const other = tagNumber(tag);
    if (other.month > last.month || (other.month === last.month && other.counter > last.counter)) {
      return yield* new ReleaseBlocked({
        message: "A newer tag exists. Reconcile any unfinished release first.",
      });
    }
  }
  if (
    !changed.some(
      (path) => !/^(?:docs\/|[^/]+\.md$|apps\/web\/src\/doedesk\/releaseNotes\.json$)/.test(path),
    )
  ) {
    return { action: "skip", reason: "No changes beyond documentation or release notes." };
  }
  const counter = last.month === slot.month ? last.counter + 1 : 0;
  return {
    action: "review",
    version: Math.floor(slot.month / 100) + "." + (slot.month % 100) + "." + counter,
  };
});

const encodePlan = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const command = Command.make(
  "doedesk-weekly-release",
  { latest: Flag.String("latest") },
  ({ latest }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const release = yield* Schema.decodeEffect(Schema.fromJsonString(latestRelease))(
        yield* fs.readFileString(latest),
      );
      const tag = "refs/tags/" + release.tag_name;
      const [candidate] = yield* gitLines(".", [
        "rev-parse",
        "--verify",
        "refs/remotes/origin/doedesk^{commit}",
      ]);
      const [base] = yield* gitLines(".", ["rev-parse", "--verify", tag + "^{commit}"]);
      if (!base || !candidate)
        return yield* new ReleaseBlocked({ message: "Missing release refs." });
      yield* git(".", ["merge-base", "--is-ancestor", base, candidate]);
      const changed = yield* git(".", [
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        base,
        candidate,
      ]);
      const plan = yield* planWeeklyRelease(
        release,
        yield* Clock.currentTimeMillis,
        yield* gitLines(".", ["tag", "--list", "v*"]),
        changed.toString().split("\0").filter(Boolean),
      );
      yield* Console.log(
        yield* encodePlan({ ...plan, previous: release.tag_name, base, candidate }),
      );
    }),
).pipe(
  Command.withDescription(
    "Read-only preflight after fetching origin/doedesk, tags and the latest GitHub release.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
