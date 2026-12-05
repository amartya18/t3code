import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FleetService from "./FleetService.ts";
import * as VoiceSendHold from "../voice/VoiceSendHold.ts";
import * as HomeService from "./HomeService.ts";

/** Home services for tests whose caller is never Home. */
export const notHomeLayer = Layer.mergeAll(
  Layer.mock(HomeService.HomeService)({
    isHome: () => Effect.succeed(false),
  }),
  Layer.mock(FleetService.FleetService)({}),
  VoiceSendHold.layer,
);
