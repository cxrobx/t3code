import { Linking } from "react-native";

import { forkInboxUrl } from "./serviceUrls";
import { linkTaskNumbers } from "./taskLinks";

/** CX fork: T-numbers in a reply open the task in the CXTasks app. */
export function withForkAppLinks(markdown: string): string {
  return forkInboxUrl() === null ? markdown : linkTaskNumbers(markdown);
}

/** Opens a link into one of Chris's own apps. Other links stay with upstream's handling. */
export function openForkAppLink(href: string): boolean {
  if (!/^(?:cxtasks|cxmail|woodshed):/i.test(href)) return false;
  Linking.openURL(href).catch((error: unknown) => {
    console.warn("[cx-fork] could not open the linked app", error);
  });
  return true;
}
