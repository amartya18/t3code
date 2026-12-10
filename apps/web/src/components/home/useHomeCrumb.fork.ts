import { useAtomValue } from "@effect/atom-react";
import { isHomeThreadId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";

import { useEnvironment } from "../../state/environments";
import { homesAtom } from "../../state/home";

/** With several Homes on, a Home's header crumb names its environment instead of its folder. */
export function useHomeCrumb(
  threadId: ThreadId,
  environmentId: EnvironmentId,
  folderName: string | undefined,
) {
  const several = useAtomValue(homesAtom, (homes) => homes.length > 1);
  const label = useEnvironment(environmentId)?.label;
  return several && isHomeThreadId(threadId) && label !== undefined ? label : folderName;
}
