import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, TerminalIcon, useCommand } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, type SideCommandsProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { HERDR_SWITCHES, HerdrToolsKind } from "./contract.ts";
import { HerdrPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { paneRoute } from "./navigation.ts";
import { HerdrPaneView } from "./panel.tsx";
import { herdrPlugin } from "./plugin.ts";
import { herdrToolCards } from "./tool-cards.tsx";

/** Open Herdr: the Herdr pane in the session view around the focus. */
export const OpenHerdr: Command = {
	id: herdrPlugin.id("open"),
	title: messages.message("openHerdr"),
	icon: TerminalIcon,
};

/** The Herdr pane's side entry's command: opens the pane in the view's area. */
function HerdrCommands({ open }: SideCommandsProps<string | undefined>) {
	useCommand(OpenHerdr, () => open());
	return null;
}

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: HerdrPane,
			title: messages.message("paneTitle"),
			icon: TerminalIcon,
			component: HerdrPaneView,
			placement: "below",
			route: paneRoute,
			keepMounted: true,
			commands: HerdrCommands,
		}),
	]);
	command(self, OpenHerdr);
	herdrToolCards(self);
	self.contribute(Translations, messages.translations);
	switchesPage(self, HerdrToolsKind, {
		title: messages.message("toolsTitle"),
		icon: TerminalIcon,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		switches: HERDR_SWITCHES,
		labels: {
			open: { label: messages.message("toolOpen"), line: messages.message("toolOpenLine") },
			run: { label: messages.message("toolRun"), line: messages.message("toolRunLine") },
			send: { label: messages.message("toolSend"), line: messages.message("toolSendLine") },
			read: { label: messages.message("toolRead"), line: messages.message("toolReadLine") },
			capture: { label: messages.message("toolCapture"), line: messages.message("toolCaptureLine") },
			list: { label: messages.message("toolList"), line: messages.message("toolListLine") },
			close: { label: messages.message("toolClose"), line: messages.message("toolCloseLine") },
			tree: { label: messages.message("toolTree"), line: messages.message("toolTreeLine") },
			peek: { label: messages.message("toolPeek"), line: messages.message("toolPeekLine") },
			prompt: { label: messages.message("toolPrompt"), line: messages.message("toolPromptLine") },
			wait: { label: messages.message("toolWait"), line: messages.message("toolWaitLine") },
			focus: { label: messages.message("toolFocus"), line: messages.message("toolFocusLine") },
		},
	});
});
