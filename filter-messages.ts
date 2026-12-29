// The command history filter's texts: optional search over local commands and the failed-only toggle.

import { herdrPlugin } from "./plugin.ts";

export const runFilterMessages = herdrPlugin.messages(
	{
		en: {
			search: "Search commands",
			searchPlaceholder: "Command, output, folder or exit:1",
			closeSearch: "Close search",
			/** `count`: failed commands in the whole history, not only the shown ones. */
			failed: (count: number) => (count === 1 ? "1 failed" : `${count} failed`),
			onlyFailed: "Show only failed commands",
			showAll: "Show all commands",
			noMatches: "No commands match the filter.",
			clearFilter: "Clear filter",
		},
		de: {
			search: "Befehle durchsuchen",
			searchPlaceholder: "Befehl, Ausgabe, Ordner oder exit:1",
			closeSearch: "Suche schließen",
			failed: (count: number) => (count === 1 ? "1 fehlgeschlagen" : `${count} fehlgeschlagen`),
			onlyFailed: "Nur fehlgeschlagene Befehle anzeigen",
			showAll: "Alle Befehle anzeigen",
			noMatches: "Keine Befehle passen zum Filter.",
			clearFilter: "Filter löschen",
		},
		"zh-Hans": {
			search: "搜索命令",
			searchPlaceholder: "命令、输出、目录或退出码:1",
			closeSearch: "关闭搜索",
			/** `count`：整个历史中的失败命令数，不只是当前显示的命令。 */
			failed: (count: number) => `${count} 条失败`,
			onlyFailed: "只看失败的命令",
			showAll: "显示全部命令",
			noMatches: "没有匹配的命令。",
			clearFilter: "清除筛选",
		},
	},
	"run-filter",
);
