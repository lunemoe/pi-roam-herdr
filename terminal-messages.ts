// The terminal find bar's, context view's and touch modifier keys' texts, kept apart from the panel catalog.

import { herdrPlugin } from "./plugin.ts";

export const terminalMessages = herdrPlugin.messages(
	{
		en: {
			findRegex: "Regular expression",
			findRegexHint: "Match output with a regular expression (linear time)",
			findContext: "Show context",
			findContextHint: "Show lines around the current match",
			findInvalid: "Invalid pattern",
			contextLines: "Lines around the current match",
			modifierCtrl: "Ctrl for the next key",
			modifierAlt: "Alt for the next key",
			modifierHint: "Tap, then press one key",
		},
		de: {
			findRegex: "Regulärer Ausdruck",
			findRegexHint: "Ausgabe mit einem regulären Ausdruck abgleichen (lineare Zeit)",
			findContext: "Kontext anzeigen",
			findContextHint: "Zeilen um den aktuellen Treffer anzeigen",
			findInvalid: "Ungültiges Muster",
			contextLines: "Zeilen um den aktuellen Treffer",
			modifierCtrl: "Strg für die nächste Taste",
			modifierAlt: "Alt für die nächste Taste",
			modifierHint: "Antippen, dann eine Taste drücken",
		},
		"zh-Hans": {
			findRegex: "正则表达式",
			findRegexHint: "用线性时间的正则表达式匹配输出",
			findContext: "显示上下文",
			findContextHint: "显示当前匹配附近的行",
			findInvalid: "匹配模式无效",
			contextLines: "当前匹配附近的行",
			modifierCtrl: "Ctrl 组合下一个按键",
			modifierAlt: "Alt 组合下一个按键",
			modifierHint: "点按后再按一个键",
		},
	},
	"terminal",
);
