import { useNavigationState } from "@react-navigation/native";
import type { ReactNode } from "react";

import { coveredByCall, HeldRegistry } from "./callCover";

export function VoiceScreenLayout(props: {
  readonly route: { readonly key: string };
  readonly children: ReactNode;
}) {
  const covered = useNavigationState((state) => coveredByCall(state.routes, props.route.key));
  return <HeldRegistry held={covered}>{props.children}</HeldRegistry>;
}
