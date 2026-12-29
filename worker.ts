// The Herdr plugin on a session's worker: the agents' Herdr tools in the namespace `zero__herdr__tools`, given through
// the Herdr tools thing in effect, each while its switch is on (`switchedTools`), with the kind's own make, config and
// switch. A new shell opens where the calling conversation works, read from the open harness at the call.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { HERDR_SWITCHES, HerdrToolsKind } from "./contract.ts";
import { herdrPlugin } from "./plugin.ts";
import { herdrTools } from "./tools.ts";

export default defineFacet((host, self) => {
	switchesTools(self, HerdrToolsKind, {
		description:
			"pi-roam-herdr: persistent shells kept in Herdr panes (open, run, send, read, capture, list, close), and seeing and " +
			"driving the Herdr session's workspaces, panes and agents (tree, peek, prompt, wait, focus).",
		names: HERDR_SWITCHES,
		seed: "pi-roam-herdr tools",
	});
	// The tools read registries (the session, the open harness): a facet's setup only contributes, so they come from a
	// host-lifetime object of its own.
	contribute(host, herdrPlugin.id("agent"), (self) => {
		const session = self.registry(WorkerRuntime).value.session;
		const harness = self.registry(SessionHarness);
		switchedTools(
			self,
			HerdrToolsKind,
			herdrTools(session, async (conversation, context) =>
				harness.value?.location(conversationKey(conversation), context),
			),
		);
	});
});
