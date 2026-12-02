import { HomeUnavailableError, type HomeEnableInput, WS_METHODS } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DefaultWorkspaceStrategy from "../orchestration-v2/DefaultWorkspaceStrategy.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as FleetService from "./FleetService.ts";
import * as HomeFolder from "./HomeFolder.ts";
import * as HomeService from "./HomeService.ts";
import * as HomeWatcher from "./HomeWatcher.ts";
import * as MemoryCapture from "./MemoryCapture.ts";

/** Home and fleet services, shared by the WebSocket and MCP transports. */
export const HomeLayer = Layer.mergeAll(
  // The same link instances the server's forwarding uses, by layer memoization.
  HomeWatcher.layer.pipe(
    Layer.provideMerge(HomeService.layer),
    Layer.provide(PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer))),
  ),
  FleetService.layer.pipe(Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry)),
  MemoryCapture.layer,
).pipe(
  Layer.provideMerge(HomeFolder.layer),
  Layer.provideMerge(DefaultWorkspaceStrategy.layer.pipe(Layer.provide(T3ProjectFileLoader.layer))),
);

/** The server's Home services for a layer built per connection; empty on a server without Home. */
export const capturedHomeLayer = Effect.gen(function* () {
  const home = yield* Effect.serviceOption(HomeService.HomeService);
  const fleet = yield* Effect.serviceOption(FleetService.FleetService);
  const folder = yield* Effect.serviceOption(HomeFolder.HomeFolder);
  let context = Context.empty();
  if (Option.isSome(home)) context = Context.add(context, HomeService.HomeService, home.value);
  if (Option.isSome(fleet)) context = Context.add(context, FleetService.FleetService, fleet.value);
  if (Option.isSome(folder)) context = Context.add(context, HomeFolder.HomeFolder, folder.value);
  return Layer.succeedContext(context);
});

export const homeRpcHandlers = Effect.gen(function* () {
  const home = yield* Effect.serviceOption(HomeService.HomeService);
  const withHome = <A>(
    run: (home: HomeService.HomeService["Service"]) => Effect.Effect<A, HomeUnavailableError>,
  ) =>
    Option.isSome(home)
      ? run(home.value)
      : Effect.fail(new HomeUnavailableError({ message: "This server runs without Home." }));
  return {
    [WS_METHODS.homeEnable]: (input: HomeEnableInput) => withHome((home) => home.enable(input)),
    [WS_METHODS.homeDisable]: (_input: unknown) => withHome((home) => home.disable),
    [WS_METHODS.homeStartFresh]: (_input: unknown) => withHome((home) => home.startFresh),
  };
});
