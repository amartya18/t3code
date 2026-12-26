import { useAtomValue } from "@effect/atom-react";
import { isHomeThreadId } from "@t3tools/contracts/home";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";

import { useEnvironment } from "../../state/environments";
import { homesAtom } from "../../state/home";

export function useHomeCrumb(
  threadId: ThreadId,
  environmentId: EnvironmentId,
  folderName: string | undefined,
) {
  const several = useAtomValue(homesAtom, (homes) => homes.length > 1);
  const label = useEnvironment(environmentId)?.label;
  return several && isHomeThreadId(threadId) && label !== undefined ? label : folderName;
}
