// The session jobs overview's own texts: scope switch, other-session marks and control states.

import { herdrPlugin } from "./plugin.ts";

export const jobMessages = herdrPlugin.messages(
	{
		en: {
			scope: "Show jobs of this session or of all Pi sessions",
			scopeMine: "This session",
			scopeAll: "All sessions",
			latestAll: "Latest job in each session shell, across all Pi sessions",
			none: "No session jobs yet.",
			noneMine: "This session has no shell jobs yet.",
			fromOther: "Other session",
			holdAuto: "Agent input",
			holdError: "Control unverified",
			holdAutoHint: "Agent tools may send input to this shell until you take manual control.",
			holdErrorHint: "Cannot verify manual control. Agent input is blocked.",
			openOther: "Open this command from another session",
			watchOther: "Monitor this shell read-only",
		},
		de: {
			scope: "Aufträge dieser Sitzung oder aller Pi-Sitzungen anzeigen",
			scopeMine: "Diese Sitzung",
			scopeAll: "Alle Sitzungen",
			latestAll: "Letzter Auftrag je Sitzungs-Shell über alle Pi-Sitzungen",
			none: "Noch keine Sitzungsaufträge.",
			noneMine: "Diese Sitzung hat noch keine Shell-Aufträge.",
			fromOther: "Andere Sitzung",
			holdAuto: "Agenteneingabe",
			holdError: "Steuerung unbestätigt",
			holdAutoHint: "Agenten können bis zur manuellen Übernahme Eingaben an diese Shell senden.",
			holdErrorHint: "Manuelle Steuerung kann nicht bestätigt werden. Agenteneingabe ist blockiert.",
			openOther: "Diesen Befehl aus einer anderen Sitzung öffnen",
			watchOther: "Diese Shell schreibgeschützt beobachten",
		},
		"zh-Hans": {
			scope: "查看此会话或全部 Pi 会话的任务",
			scopeMine: "此会话",
			scopeAll: "全部会话",
			latestAll: "所有 Pi 会话中各 Shell 的最近一次执行",
			none: "还没有会话任务。",
			noneMine: "此会话还没有 Shell 任务。",
			fromOther: "其他会话",
			holdAuto: "Agent 可输入",
			holdError: "控制权未知",
			holdAutoHint: "人工接管前，Agent 工具可以向此 Shell 发送输入。",
			holdErrorHint: "无法验证人工控制，Agent 输入已阻止。",
			openOther: "打开其他会话的这条命令",
			watchOther: "以只读方式监看此 Shell",
		},
	},
	"jobs",
);
