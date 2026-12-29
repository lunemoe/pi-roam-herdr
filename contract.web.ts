// The plugin's names on the page: the Herdr side entry of a session view (`SessionParts`).

import { plugin } from "@earendil-works/pi-roam/v1/web";

const herdrWeb = plugin("pi-roam-herdr");

/** The Herdr pane: a side entry of `SessionParts` showing the Herdr session and an interactive pane. */
export const HerdrPane = herdrWeb.sidePart<string | undefined>("pane");
