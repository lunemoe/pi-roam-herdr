import { herdrPlugin } from "./plugin.ts";
export const placementMessages = herdrPlugin.messages(
	{
		en: { inWorkspace: "New tab in this workspace" },
		de: { inWorkspace: "Neuer Tab in diesem Workspace" },
		"zh-Hans": { inWorkspace: "在当前工作区新建标签页" },
	},
	"placement",
);
