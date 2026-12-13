import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { calendarDates, toLatinDigits } from "./calendar.ts";
import { FileLabels } from "./fileLabels.ts";
import {
  type EntityKind,
  isEntityKind,
  isProfileKind,
  makePlaceholder,
  mayHoldPlaceholder,
  placeholderPattern,
} from "./placeholders.ts";
import { makeValueMatcher, type ValueMatcher, writtenAfter } from "./valueMatch.ts";

export interface VaultEntry {
  readonly token: string;
  readonly kind: EntityKind;
  /** The value restored when the model writes the token. The first spelling seen. */
  readonly value: string;
  /** Every spelling that maps to this token. */
  readonly surfaces: ReadonlyArray<string>;
  readonly createdAt: string;
  /**
   * The value comes from a sealed document. It is restored only where the person reads it (the
   * assistant's own text, a file finished for them), never in what a tool is run with: a tool
   * could print it back in another form.
   */
  readonly sealed?: boolean;
  /** sealed: what the value is filed under when that is not its spelling (see `sealedTokenFor`). */
  readonly sealedKey?: string;
  /**
   * When the person stopped masking this value (see `Vault.release`). It is sent as written and
   * never given a stand-in again; the entry stays so that its old stand-in still restores.
   */
  readonly releasedAt?: string;
  /**
   * When the person asked for this value to be hidden wherever it stands (see `Vault.pin`). It
   * is found in any case, and listed as theirs.
   */
  readonly pinnedAt?: string;
  /** Optional fields restore normally, but are never learned as identifiers across folders. */
  readonly profile?: string;
}

interface StoredVault {
  readonly version: 1;
  readonly entries: ReadonlyArray<VaultEntry>;
  /** How many times the person changed what is hidden and what is not (see `rulesRevision`). */
  readonly rules?: number;
}

const ARABIC_MARKS = /[ً-ْٰـ]/g;

/** Two spellings with the same key are the same real-world value. */
export const normalizeForVault = (value: string): string =>
  value
    .normalize("NFKC")
    .replace(ARABIC_MARKS, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Words a caller leaves alone for one text, by their keys: see `Vault.findKnown`. */
export type ValuesLeftAlone = ReadonlySet<string>;

/**
 * The table that turns real values into placeholders and back. It never leaves the machine.
 *
 * Tokens are random, not derived from the value, so a token reveals nothing and cannot be
 * reversed by guessing inputs.
 */
export class Vault {
  /** What a provider is told a sealed file is called, written wherever its name stands. */
  readonly fileLabels = new FileLabels();
  readonly #byToken = new Map<string, VaultEntry>();
  readonly #tokenByKey = new Map<string, string>();
  /** Sealed values are filed apart: looking up an ordinary value never yields a sealed token. */
  readonly #profileByKey = new Map<string, string>();
  readonly #dayOrigins = new Map<string, number>();
  readonly #sealedByKey = new Map<string, string>();
  /** Values the person stopped masking, by key, with the token each one had. */
  readonly #releasedByKey = new Map<string, string>();
  readonly #filePath: string | undefined;
  /** Every spelling in the order it became known, for `spellingsSince`. */
  readonly #spellings: Array<{ readonly surface: string; readonly kind: EntityKind }> = [];
  #epoch = 0;
  #rules = 0;
  #known: ValueMatcher | undefined | null = null;
  #knownWithSealed: ValueMatcher | undefined | null = null;
  #releasedValues: ValueMatcher | undefined | null = null;
  #saveTimer: NodeJS.Timeout | undefined;

  constructor(filePath?: string) {
    this.#filePath = filePath;
    if (filePath !== undefined) this.#load(filePath);
  }

  /**
   * Changes when a value stops being masked or is masked again. With `spellingCount`, it lets a
   * caller that keeps a masked text tell whether the text could come out differently now.
   */
  get epoch(): number {
    return this.#epoch;
  }

  /**
   * Changes when the person pins a value, or stops or resumes masking one, and is kept with the
   * vault. What was found in a file before the change is looked for again (see `deidentifyFile`).
   */
  get rulesRevision(): number {
    return this.#rules;
  }

  get hasSealedValues(): boolean {
    return this.#sealedByKey.size > 0;
  }

  get spellingCount(): number {
    return this.#spellings.length;
  }

  /** The spellings that became known after the first `count`, sealed values included. */
  spellingsSince(
    count: number,
  ): ReadonlyArray<{ readonly surface: string; readonly kind: EntityKind }> {
    return this.#spellings.slice(count);
  }

  /** Values that are replaced now: the ones the person stopped masking are not counted. */
  get size(): number {
    return this.#byToken.size - this.released().length;
  }

  entries(): ReadonlyArray<VaultEntry> {
    return [...this.#byToken.values()].filter((entry) => entry.releasedAt === undefined);
  }

  /** The values the person stopped masking, each with the stand-in it had. */
  released(): ReadonlyArray<VaultEntry> {
    return [...this.#byToken.values()].filter((entry) => entry.releasedAt !== undefined);
  }

  /** True when the person stopped masking this value, in any spelling that normalizes the same. */
  isReleased(surface: string): boolean {
    return this.#releasedByKey.size > 0 && this.#releasedByKey.has(normalizeForVault(surface));
  }

  /**
   * Stops masking a value: for a word that is not personal data, such as a word of code a detector
   * took for a name. From then on it is sent as written, wherever it stands in a conversation,
   * and no detector can bring it back. Its stand-in still restores, since a model that saw it may
   * write it again. A sealed value is never released: undefined.
   */
  release(token: string): VaultEntry | undefined {
    const entry = this.#byToken.get(token);
    if (
      entry === undefined ||
      entry.sealed === true ||
      entry.profile !== undefined ||
      entry.releasedAt !== undefined
    ) {
      return undefined;
    }
    const released = { ...entry, releasedAt: new Date().toISOString() };
    this.#byToken.set(token, released);
    for (const key of this.#keysOf(entry)) {
      if (this.#tokenByKey.get(key) === token) this.#tokenByKey.delete(key);
      this.#releasedByKey.set(key, token);
    }
    this.#epoch += 1;
    this.#rules += 1;
    this.#changed();
    return released;
  }

  /**
   * Stops masking a value by its spelling, whether or not it was ever masked: a word the person
   * says is not personal data before a detector takes it for a name. Undefined, and nothing
   * changed, for a value of a sealed document and for one already released.
   */
  releaseValue(kind: EntityKind, surface: string): VaultEntry | undefined {
    const key = normalizeForVault(surface);
    if (this.#sealedByKey.has(key) || this.#releasedByKey.has(key)) return undefined;
    return this.release(this.tokenFor(kind, surface));
  }

  /** The entry of a value the person stopped masking, in any spelling that normalizes the same. */
  releasedEntry(surface: string): VaultEntry | undefined {
    const token = this.#releasedByKey.get(normalizeForVault(surface));
    return token === undefined ? undefined : this.#byToken.get(token);
  }

  /**
   * Hides a value wherever it stands from now on, because the person said so: it is searched for
   * in every file and message like any value masked before, and in any case. A value they had
   * stopped masking is masked again. Returns its stand-in.
   */
  pin(kind: EntityKind, surface: string): string {
    const released = this.#releasedByKey.get(normalizeForVault(surface));
    if (released !== undefined) this.restore(released);
    const token = this.tokenFor(kind, surface);
    const entry = this.#byToken.get(token);
    if (entry !== undefined && entry.pinnedAt === undefined) {
      this.#byToken.set(token, { ...entry, pinnedAt: new Date().toISOString() });
      // Only a change counts: files are searched again when it does.
      this.#rules += 1;
      this.#changed();
    }
    return token;
  }

  /** Takes a value off the person's own list. It stays masked like any value found before. */
  unpin(token: string): boolean {
    const entry = this.#byToken.get(token);
    if (entry?.pinnedAt === undefined) return false;
    const { pinnedAt: _pinnedAt, ...plain } = entry;
    this.#byToken.set(token, plain);
    this.#rules += 1;
    this.#changed();
    return true;
  }

  /** What kind a value is held as, masked or released, or nothing where it is not held. */
  kindOf(surface: string): EntityKind | undefined {
    const key = normalizeForVault(surface);
    const token = this.#tokenByKey.get(key) ?? this.#releasedByKey.get(key);
    return token === undefined ? undefined : this.#byToken.get(token)?.kind;
  }

  /** True for a value of a sealed document, by its spelling. */
  isSealedValue(surface: string): boolean {
    return this.#sealedByKey.has(normalizeForVault(surface));
  }

  /** True when the person asked for this value to be hidden wherever it stands. */
  isPinned(surface: string): boolean {
    const token = this.#tokenByKey.get(normalizeForVault(surface));
    return token !== undefined && this.#byToken.get(token)?.pinnedAt !== undefined;
  }

  /** Masks a released value again, under the stand-in it had. False when it was not released. */
  restore(token: string): boolean {
    const entry = this.#byToken.get(token);
    if (entry?.releasedAt === undefined) return false;
    const { releasedAt: _releasedAt, ...active } = entry;
    this.#byToken.set(token, active);
    for (const key of this.#keysOf(entry)) {
      if (this.#releasedByKey.get(key) === token) this.#releasedByKey.delete(key);
      this.#tokenByKey.set(key, token);
    }
    this.#epoch += 1;
    this.#rules += 1;
    this.#changed();
    return true;
  }

  #keysOf(entry: VaultEntry): ReadonlySet<string> {
    return new Set([entry.value, ...entry.surfaces].map(normalizeForVault));
  }

  /** The token for a value, minting one the first time the value is seen. */
  tokenFor(kind: EntityKind, surface: string, profile?: string, searchable = true): string {
    if (isProfileKind(kind)) {
      // A value already protected as a direct identifier never acquires a revealing hint.
      if (kind === "DAY" || kind === "BAND") {
        const known = this.#tokenByKey.get(normalizeForVault(surface));
        if (known !== undefined) return known;
      }
      const scope = profile ?? "";
      const profileKey = JSON.stringify([scope, kind, surface]);
      return (
        this.#profileByKey.get(profileKey) ??
        this.#mint(kind, profileKey, surface, [], false, undefined, scope)
      );
    }
    const key = normalizeForVault(surface);
    const existing = this.#tokenByKey.get(key);
    if (existing !== undefined) {
      const entry = this.#byToken.get(existing);
      if (searchable && entry !== undefined && !entry.surfaces.includes(surface)) {
        this.#byToken.set(existing, { ...entry, surfaces: [...entry.surfaces, surface] });
        this.#spellings.push({ surface, kind: entry.kind });
        this.#changed();
      }
      return existing;
    }
    // A released value keeps its one entry. Callers leave it alone: see `isReleased`.
    const released = this.#releasedByKey.get(key);
    if (released !== undefined) return released;
    return this.#mint(kind, key, surface, searchable ? [surface] : [], false);
  }

  /**
   * The token for a value of a sealed document, filed apart from ordinary values so that a
   * detector finding a model's guess never hands back a sealed stand-in. Not `findable`: too
   * common to search for ("60"), restored only. `filedAs`: a key other than the spelling.
   */
  sealedTokenFor(kind: EntityKind, surface: string, findable: boolean, filedAs?: string): string {
    const key = filedAs ?? normalizeForVault(surface);
    const existing = this.#sealedByKey.get(key);
    if (existing !== undefined) return existing;
    return this.#mint(kind, key, surface, findable ? [surface] : [], true, filedAs);
  }

  /** True when the token stands for a value of a sealed document. */
  isSealed(token: string): boolean {
    return this.#byToken.get(token)?.sealed === true;
  }

  /** True when `text` holds a token of a sealed value. */
  holdsSealedToken(text: string): boolean {
    if (!mayHoldPlaceholder(text)) return false;
    for (const match of text.matchAll(placeholderPattern())) {
      if (this.isSealed(match[0])) return true;
    }
    return false;
  }

  // No calendar conversion or assumed day/month order. Day zero is the first eligible
  // event in this folder, not a fixed epoch which would disclose every date.
  #utility(kind: EntityKind, value: string, scope: string): string | undefined {
    if (kind === "BAND") {
      const age = Number(toLatinDigits(value));
      if (Number.isInteger(age) && age >= 20 && age < 110) {
        const from = Math.floor(age / 10) * 10;
        return "AGE" + from + "TO" + (from + 9);
      }
    }
    if (kind === "DAY" && scope !== "") {
      const [date] = calendarDates(value, () => "date");
      if (date?.isoDay !== undefined && date.start === 0 && date.end === value.length) {
        const origin = this.#dayOrigins.get(scope) ?? date.isoDay;
        this.#dayOrigins.set(scope, origin);
        return "DAY" + (date.isoDay >= origin ? "PLUS" : "MINUS") + Math.abs(date.isoDay - origin);
      }
    }
    return undefined;
  }

  #mint(
    kind: EntityKind,
    key: string,
    value: string,
    surfaces: ReadonlyArray<string>,
    sealed: boolean,
    sealedKey?: string,
    profile?: string,
  ): string {
    const hint = profile === undefined ? undefined : this.#utility(kind, value, profile);
    const fresh = () => {
      const token = makePlaceholder(kind, NodeCrypto.randomBytes(8));
      return hint === undefined ? token : token.replace("_" + kind + "_", "_" + hint + "_");
    };
    let token = fresh();
    while (this.#byToken.has(token)) token = fresh();
    this.#byToken.set(token, {
      token,
      kind,
      value,
      surfaces,
      createdAt: new Date().toISOString(),
      ...(sealed ? { sealed: true } : {}),
      ...(sealedKey === undefined ? {} : { sealedKey }),
      ...(profile === undefined ? {} : { profile }),
    });
    if (profile !== undefined) this.#profileByKey.set(key, token);
    else (sealed ? this.#sealedByKey : this.#tokenByKey).set(key, token);
    for (const surface of surfaces) this.#spellings.push({ surface, kind });
    this.#changed();
    return token;
  }

  /** True when this value, in any spelling that normalizes the same, has a token. */
  has(surface: string): boolean {
    return this.#tokenByKey.has(normalizeForVault(surface));
  }

  resolve(token: string): string | undefined {
    return this.#byToken.get(token)?.value;
  }

  /**
   * Replaces every known value in `text`, leaving existing placeholders alone. The values of
   * sealed documents are looked for only with `sealed`. That is never set for what a tool
   * returned: a model could write its guesses to a file, read it back, and see which one became
   * a stand-in. `except`: values left as written in this text, by `normalizeForVault`.
   */
  maskKnown(written: string, sealed = false, except?: ValuesLeftAlone): string {
    const text = this.fileLabels.write(written);
    let masked = "";
    let cursor = 0;
    for (const known of this.findKnown(text, sealed, except)) {
      masked += text.slice(cursor, known.start) + known.token;
      cursor = known.end;
    }
    return cursor === 0 ? text : masked + text.slice(cursor);
  }

  /**
   * Where known values stand in `text`, with the token of each: what `maskKnown` would replace,
   * for a caller that has to cover the value somewhere other than in the text itself.
   */
  findKnown(
    text: string,
    sealed = false,
    except?: ValuesLeftAlone,
    /** Only in a spelling the vault holds: for a text that is not prose (see `ValueMatcher`). */
    exact = false,
  ): ReadonlyArray<{ readonly start: number; readonly end: number; readonly token: string }> {
    return this.#findWith(this.#knownValues(sealed), text, except, exact);
  }

  /**
   * Where the values the person stopped masking stand in `text`, with the stand-in each one
   * had: what is sent as written because they said so, for showing it to them.
   */
  findReleased(
    text: string,
  ): ReadonlyArray<{ readonly start: number; readonly end: number; readonly token: string }> {
    if (this.#releasedValues === null) {
      this.#releasedValues = makeValueMatcher(
        this.released().flatMap((entry) =>
          entry.surfaces.map((surface) => ({ surface, id: entry.token, anyCase: true })),
        ),
      );
    }
    return this.#findWith(this.#releasedValues, text);
  }

  #findWith(
    matcher: ValueMatcher | undefined,
    text: string,
    except?: ValuesLeftAlone,
    exact = false,
  ): ReadonlyArray<{ readonly start: number; readonly end: number; readonly token: string }> {
    if (matcher === undefined) return [];
    const found: Array<{ start: number; end: number; token: string }> = [];
    const scan = (segment: string, offset: number) => {
      for (const match of matcher.find(segment, exact)) {
        if (
          except !== undefined &&
          except.size > 0 &&
          except.has(normalizeForVault(segment.slice(match.start, match.end)))
        ) {
          continue;
        }
        found.push({ start: offset + match.start, end: offset + match.end, token: match.id });
      }
    };
    // A stand-in written out in the text is not searched: it is not the person's value.
    let cursor = 0;
    if (mayHoldPlaceholder(text)) {
      for (const match of text.matchAll(placeholderPattern())) {
        scan(text.slice(cursor, match.index), cursor);
        cursor = match.index + match[0].length;
      }
    }
    scan(cursor === 0 ? text : text.slice(cursor), cursor);
    return found;
  }

  /**
   * Restores real values. `jsonFragment` escapes them for insertion inside a JSON string. The
   * values of sealed documents are restored only with `sealed`: see `VaultEntry.sealed`.
   */
  unmask(
    text: string,
    jsonFragment = false,
    sealed = false,
    restored?: Set<string>,
    /** How a value is written where it stands, given the text on either side of its stand-in. */
    written?: (token: string, value: string, before: string, after: string) => string,
    /** The end of the text that came before `text`, when it is one piece of a longer one. */
    leading = "",
  ): string {
    if (!mayHoldPlaceholder(text)) return text;
    return text.replace(placeholderPattern(), (token, offset: number) => {
      const entry = this.#byToken.get(token);
      if (entry === undefined) return token;
      const before = text.slice(0, offset);
      const after = text.slice(offset + token.length);
      // Inside a file's label the value is written as the file's name writes it. A name is no
      // secret from a tool, which finds the file by it: a sealed value's part of one comes back.
      const inName = this.fileLabels.spelling(token, leading + before, after);
      if (entry.sealed === true && !sealed && inName === undefined) return token;
      restored?.add(token);
      // After ل a value that starts with ال is written without its ا: «للمنصوري».
      const whole = writtenAfter(entry.value, before);
      const value =
        inName ??
        (jsonFragment || written === undefined ? whole : written(token, whole, before, after));
      return jsonFragment ? JSON.stringify(value).slice(1, -1) : value;
    });
  }

  /**
   * Whether a value may be shown in another spelling, such as without its unit. A client sends
   * the text back, sometimes reworded: a value that is searched for is shown another way only if
   * that spelling is searched for from now on (`searchable`). One never searched for loses nothing.
   */
  writtenAs(token: string, spelling: string, searchable: boolean): boolean {
    const entry = this.#byToken.get(token);
    if (entry === undefined) return false;
    if (entry.surfaces.length === 0 || entry.surfaces.includes(spelling)) return true;
    if (!searchable) return false;
    this.#byToken.set(token, { ...entry, surfaces: [...entry.surfaces, spelling] });
    this.#spellings.push({ surface: spelling, kind: entry.kind });
    this.#changed();
    return true;
  }

  flush(): void {
    if (this.#saveTimer !== undefined) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = undefined;
    }
    this.#save();
  }

  #knownValues(withSealed: boolean): ValueMatcher | undefined {
    const cached = withSealed ? this.#knownWithSealed : this.#known;
    if (cached !== null) return cached;
    const values: Array<{ surface: string; id: string; anyCase: boolean }> = [];
    // Sealed first, so that a value held both ways keeps its ordinary token.
    for (const sealed of withSealed ? [true, false] : [false]) {
      for (const entry of this.#byToken.values()) {
        if ((entry.sealed === true) !== sealed || entry.releasedAt !== undefined) continue;
        for (const surface of entry.surfaces) {
          values.push({ surface, id: entry.token, anyCase: entry.pinnedAt !== undefined });
        }
      }
    }
    const known = makeValueMatcher(values);
    if (withSealed) this.#knownWithSealed = known;
    else this.#known = known;
    return known;
  }

  #changed(): void {
    this.#known = null;
    this.#knownWithSealed = null;
    this.#releasedValues = null;
    if (this.#filePath === undefined || this.#saveTimer !== undefined) return;
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = undefined;
      this.#save();
    }, 250);
    this.#saveTimer.unref();
  }

  #save(): void {
    if (this.#filePath === undefined) return;
    const stored: StoredVault = {
      version: 1,
      entries: [...this.#byToken.values()],
      ...(this.#rules === 0 ? {} : { rules: this.#rules }),
    };
    NodeFS.mkdirSync(NodePath.dirname(this.#filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.#filePath}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, JSON.stringify(stored), { mode: 0o600 });
    NodeFS.renameSync(temporary, this.#filePath);
  }

  #load(filePath: string): void {
    let raw: string;
    try {
      raw = NodeFS.readFileSync(filePath, "utf8");
    } catch {
      return;
    }
    const parsed = JSON.parse(raw) as Partial<StoredVault>;
    if (typeof parsed.rules === "number") this.#rules = parsed.rules;
    for (const entry of parsed.entries ?? []) {
      if (typeof entry.token !== "string" || !isEntityKind(entry.kind)) continue;
      if (typeof entry.value !== "string" || !Array.isArray(entry.surfaces)) continue;
      this.#byToken.set(entry.token, entry);
      if (typeof entry.profile === "string") {
        this.#profileByKey.set(
          JSON.stringify([entry.profile, entry.kind, entry.value]),
          entry.token,
        );
        this.#utility(entry.kind, entry.value, entry.profile);
        continue;
      }
      // A sealed value that is never searched for has no surface, and is still one value.
      if (typeof entry.sealedKey === "string") {
        this.#sealedByKey.set(entry.sealedKey, entry.token);
        continue;
      }
      const byKey =
        entry.releasedAt !== undefined
          ? this.#releasedByKey
          : entry.sealed === true
            ? this.#sealedByKey
            : this.#tokenByKey;
      for (const surface of [entry.value, ...entry.surfaces]) {
        byKey.set(normalizeForVault(surface), entry.token);
      }
    }
  }
}
