import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, useCommand } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { preferenceView } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	composerPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { CommandActivity, failedRun, sessionRuns } from "./activity.tsx";
import { useHerdrState } from "./alerts.ts";
import { attentionMessages } from "./attention-messages.ts";
import { registerAttention } from "./attention-view.tsx";
import { HERDR_SWITCHES, HerdrToolsKind } from "./contract.ts";
import { HerdrPane } from "./contract.web.ts";
import { coreMessages } from "./core-messages.ts";
import { deliveryMessages } from "./delivery-messages.ts";
import { runFilterMessages } from "./filter-messages.ts";
import { jobMessages } from "./job-messages.ts";
import { linkMessages } from "./link-messages.ts";
import { messages } from "./messages.ts";
import { paneRoute } from "./navigation.ts";
import { notifyMessages } from "./notify-messages.ts";
import { HerdrPaneView } from "./panel.tsx";
import { ComposerHerdr, HerdrMark, HerdrTabName, paneCommands } from "./pi-chat.tsx";
import { placementMessages } from "./placement-messages.ts";
import { herdrPlugin } from "./plugin.ts";
import { projectMessages } from "./project-messages.ts";
import { runMessages } from "./run-messages.ts";
import { HerdrAppearance } from "./settings.ts";
import { AppearancePicker } from "./settings-view.tsx";
import { terminalMessages } from "./terminal-messages.ts";
import { herdrToolCards } from "./tool-cards.tsx";

/** Open Herdr: the Herdr pane in the session view around the focus. */
export const OpenHerdr: Command = {
	id: herdrPlugin.id("open"),
	title: messages.message("openHerdr"),
	icon: HerdrMark,
};

/** The Herdr pane's side entry's command: opens the pane in the view's area. */
function HerdrCommands({ open, session }: SideCommandsProps<string | undefined>) {
	const { body } = useHerdrState(true);
	const jobs = sessionRuns(body?.snapshot, session);
	const recent = jobs[0];
	const failed = jobs.find((item) => failedRun(item.run));
	useCommand(paneCommands.failedCmd, failed ? () => open(failed.target) : undefined);
	useCommand(paneCommands.recentCmd, recent ? () => open(recent.target) : undefined);
	useCommand(OpenHerdr, () => open());
	return null;
}

export default defineFacet((_host, self) => {
	preferenceView(self, {
		preference: HerdrAppearance,
		title: messages.message("settingsGroup"),
		description: messages.message("settingsThemeHint"),
		component: AppearancePicker,
	});
	self.contribute(SessionParts, [
		sidePart({
			token: HerdrPane,
			title: messages.message("paneTitle"),
			icon: HerdrMark,
			component: HerdrPaneView,
			placement: "beside",
			tabName: HerdrTabName,
			route: paneRoute,
			keepMounted: true,
			commands: HerdrCommands,
		}),
	]);
	command(self, OpenHerdr);
	for (const action of Object.values(paneCommands)) command(self, action);
	composerPart(self, { slot: "footer", part: herdrPlugin.id("composer"), component: ComposerHerdr });
	composerPart(self, { slot: "below", part: herdrPlugin.id("activity"), component: CommandActivity });
	herdrToolCards(self);
	registerAttention(self);
	self.contribute(Translations, [
		...messages.translations,
		...attentionMessages.translations,
		...coreMessages.translations,
		...linkMessages.translations,
		...deliveryMessages.translations,
		...runMessages.translations,
		...notifyMessages.translations,
		...jobMessages.translations,
		...terminalMessages.translations,
		...projectMessages.translations,
		...placementMessages.translations,
		...runFilterMessages.translations,
	]);
	switchesPage(self, HerdrToolsKind, {
		title: messages.message("toolsTitle"),
		icon: HerdrMark,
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
			delivery: { label: deliveryMessages.message("title"), line: deliveryMessages.message("toolLine") },
			prompt: { label: messages.message("toolPrompt"), line: messages.message("toolPromptLine") },
			wait: { label: messages.message("toolWait"), line: messages.message("toolWaitLine") },
			focus: { label: messages.message("toolFocus"), line: messages.message("toolFocusLine") },
			service: { label: messages.message("toolService"), line: messages.message("toolServiceLine") },
		},
	});
});
