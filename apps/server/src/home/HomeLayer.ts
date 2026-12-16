import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as VoiceSendHold from "../voice/VoiceSendHold.ts";
import * as FleetService from "./FleetService.ts";
import * as HomeService from "./HomeService.ts";
import * as HomeWatcher from "./HomeWatcher.ts";
import * as HostPressureWatcher from "./HostPressureWatcher.ts";
import * as LinkedPressure from "./LinkedPressure.ts";
import * as MemoryCapture from "./MemoryCapture.ts";

/** Home and fleet services, shared by the WebSocket and MCP transports. */
export const HomeLayer = Layer.mergeAll(
  // The same link instances the server's forwarding uses, by layer memoization.
  Layer.mergeAll(HomeWatcher.layer, HostPressureWatcher.layer, LinkedPressure.layer).pipe(
    Layer.provideMerge(HomeService.layer),
    Layer.provide(PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer))),
  ),
  MemoryCapture.layer,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      FleetService.layer.pipe(
        Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
      ),
      VoiceSendHold.layer,
    ),
  ),
);
