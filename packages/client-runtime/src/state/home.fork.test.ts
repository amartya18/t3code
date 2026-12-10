import { EnvironmentId, type ServerSettings, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { createHomesAtom, type HomeHost, launchingHome } from "./home.ts";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const linked = EnvironmentId.make("linked");
const unknown = EnvironmentId.make("unknown");

const home = (environmentId: EnvironmentId): HomeHost => ({
  environmentId,
  threadId: ThreadId.make(`home:${environmentId}`),
});

const noLinks = () => new Set<EnvironmentId>();

describe("launchingHome", () => {
  it("gives every launched thread to the only Home, without reading links", () => {
    const only = home(laptop);
    const linkedFrom = () => {
      throw new Error("read links with one Home");
    };
    expect(launchingHome(unknown, [only], linkedFrom)).toBe(only);
  });

  it("prefers the Home on the thread's own environment", () => {
    const homes = [home(laptop), home(server)];
    const allLinked = () => new Set([laptop, server]);
    expect(launchingHome(server, homes, allLinked)).toBe(homes[1]);
  });

  it("falls back to a Home whose environment links to the thread's environment", () => {
    const homes = [home(laptop), home(server)];
    const linkedFrom = (environmentId: EnvironmentId) =>
      new Set(environmentId === server ? [linked] : []);
    expect(launchingHome(linked, homes, linkedFrom)).toBe(homes[1]);
  });

  it("shows a thread no Home watches under no Home", () => {
    expect(launchingHome(unknown, [home(laptop), home(server)], noLinks)).toBeNull();
  });
});

describe("createHomesAtom", () => {
  const settingsWithHome = (environmentId: EnvironmentId) =>
    Atom.make({ home: { threadId: home(environmentId).threadId } } as ServerSettings);
  const catalog = (ids: ReadonlyArray<EnvironmentId>): EnvironmentCatalogState => ({
    isReady: true,
    entries: new Map(ids.map((id) => [id, { enabled: true } as ConnectionCatalogEntry])),
  });

  it("lists every environment's Home with the primary environment's first", () => {
    const homesAtom = createHomesAtom({
      catalogValueAtom: Atom.make(catalog([server, laptop])),
      settingsValueAtom: settingsWithHome,
      primaryEnvironmentIdAtom: Atom.make<EnvironmentId | null>(laptop),
    });
    const homes = AtomRegistry.make().get(homesAtom);
    expect(homes.map((host) => host.environmentId)).toEqual([laptop, server]);
  });
});
