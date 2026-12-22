import type { FieldKind } from "@svartz/theme-wiki/page-types";

export interface Place {
  readonly zoom: number;
  readonly latitude: number;
  readonly longitude: number;
}

export interface PlaceSettings {
  /** The date field that says when the place opened. */
  readonly since?: string;
}

const LINK = /^https:\/\/www\.openstreetmap\.org\/#map=(\d{1,2})\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/;

const place: FieldKind<Place, PlaceSettings> = {
  name: "place",
  settings: ({ since }) =>
    since === undefined || typeof since === "string"
      ? { ok: true, value: { since } }
      : { ok: false, problem: "`since` must name a date field" },
  describe: () => "An OpenStreetMap link to a place",
  parse(raw) {
    const match = LINK.exec(String(raw).trim());
    if (!match) return { ok: false, problem: `expected an OpenStreetMap link, got "${raw}"` };
    const [zoom, latitude, longitude] = match.slice(1).map(Number) as [number, number, number];
    return { ok: true, value: { zoom, latitude, longitude } };
  },
  text: ({ latitude, longitude }) => `${latitude}, ${longitude}`,
};

export default place;
