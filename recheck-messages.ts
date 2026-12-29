// The failure-to-recheck record texts: owner-only evidence, explicit unknown states and owner confirmation.

import { herdrPlugin } from "./plugin.ts";

export const recheckMessages = herdrPlugin.messages(
	{
		en: {
			title: "Recheck records",
			recordFailure: "Record failure evidence",
			recorded: "Recorded for recheck",
			statusAwaiting: "Awaiting recheck",
			statusPassed: "Recheck passed · awaiting owner confirmation",
			statusFailed: "Recheck still fails",
			statusAccepted: "Owner confirmed resolved",
			ownerHint:
				"A passing recheck is evidence only. Only the owner confirms that the original problem is resolved.",
			snapshotNote: "Git and folder values are recorded snapshots, not a diagnosis of the cause.",
			checkPassed: "Recheck passed",
			checkFailed: "Recheck still fails",
			confirmResolved: "Owner confirms resolved",
			reopen: "Reopen for review",
			remove: "Remove record",
			confirmRemove: "Confirm remove",
			link: "Link as recheck",
			linkLabel: "Later run in this shell",
			noCandidates: "Run the check again in this shell, then link the new run.",
			exit: (code: number) => `exit ${code}`,
			failureSide: "failure record",
			checkSide: "recheck",
			detached: "detached HEAD",
			noCommit: "no commit yet",
			dirty: "uncommitted changes",
			clean: "clean working tree",
			gitReason: (reason: string): string => {
				if (reason === "missing-cwd") return "launch folder unavailable";
				if (reason === "not-repo") return "not a Git repository";
				if (reason === "git-missing") return "git not found";
				if (reason === "timeout") return "git timed out";
				if (reason === "failed") return "git inspection failed";
				return "no Git snapshot was recorded for this run";
			},
			gitUnavailable: (reason: string) => `Git unavailable: ${reason}`,
			changeCwd: (from: string, to: string) => `folder ${from} → ${to}`,
			changeUnknown: (details: string) =>
				details
					? `Git state unavailable; cannot tell what changed between runs (${details})`
					: "Git state unavailable; cannot tell what changed between runs",
			sideReason: (side: string, reason: string) => `${side}: ${reason}`,
			changeNone: "No recorded Git change between the two snapshots",
			changeContentNotCompared: "working tree stayed dirty; file contents were not compared",
			changeWorktree: "different Git worktree",
			changeBranch: (from: string, to: string) => `branch ${from} → ${to}`,
			changeCommit: (from: string, to: string) => `commit ${from} → ${to}`,
			changeWorkingTree: "working tree status list changed",
		},
		de: {
			title: "Erneut-prüfen-Einträge",
			recordFailure: "Fehlerbeleg aufzeichnen",
			recorded: "Zur Nachprüfung aufgezeichnet",
			statusAwaiting: "Nachprüfung ausstehend",
			statusPassed: "Nachprüfung bestanden · Bestätigung durch Eigentümer ausstehend",
			statusFailed: "Nachprüfung schlägt weiter fehl",
			statusAccepted: "Vom Eigentümer als gelöst bestätigt",
			ownerHint:
				"Eine bestandene Nachprüfung ist nur ein Beleg. Nur der Eigentümer bestätigt, dass das ursprüngliche Problem gelöst ist.",
			snapshotNote: "Git- und Ordnerwerte sind aufgezeichnete Momentaufnahmen, keine Ursachendiagnose.",
			checkPassed: "Nachprüfung bestanden",
			checkFailed: "Nachprüfung schlägt weiter fehl",
			confirmResolved: "Eigentümer bestätigt gelöst",
			reopen: "Zur erneuten Prüfung öffnen",
			remove: "Eintrag entfernen",
			confirmRemove: "Entfernen bestätigen",
			link: "Als Nachprüfung verknüpfen",
			linkLabel: "Späterer Lauf in dieser Shell",
			noCandidates: "Die Prüfung in dieser Shell erneut ausführen und den neuen Lauf verknüpfen.",
			exit: (code: number) => `Exit-Code ${code}`,
			failureSide: "Fehleraufzeichnung",
			checkSide: "Nachprüfung",
			detached: "losgelöster HEAD",
			noCommit: "noch kein Commit",
			dirty: "nicht committete Änderungen",
			clean: "sauberer Arbeitsbaum",
			gitReason: (reason: string): string => {
				if (reason === "missing-cwd") return "Startordner nicht verfügbar";
				if (reason === "not-repo") return "kein Git-Repository";
				if (reason === "git-missing") return "git nicht gefunden";
				if (reason === "timeout") return "git-Zeitüberschreitung";
				if (reason === "failed") return "Git-Prüfung fehlgeschlagen";
				return "für diesen Lauf wurde kein Git-Snapshot aufgezeichnet";
			},
			gitUnavailable: (reason: string) => `Git nicht verfügbar: ${reason}`,
			changeCwd: (from: string, to: string) => `Ordner ${from} → ${to}`,
			changeUnknown: (details: string) =>
				details
					? `Git-Status nicht verfügbar; Änderungen zwischen den Läufen unbekannt (${details})`
					: "Git-Status nicht verfügbar; Änderungen zwischen den Läufen unbekannt",
			sideReason: (side: string, reason: string) => `${side}: ${reason}`,
			changeNone: "Keine aufgezeichnete Git-Änderung zwischen den beiden Momentaufnahmen",
			changeContentNotCompared: "Arbeitsbaum blieb geändert; Dateiinhalte wurden nicht verglichen",
			changeWorktree: "anderer Git-Arbeitsbaum",
			changeBranch: (from: string, to: string) => `Branch ${from} → ${to}`,
			changeCommit: (from: string, to: string) => `Commit ${from} → ${to}`,
			changeWorkingTree: "Liste der Arbeitsbaumänderungen hat sich geändert",
		},
		"zh-Hans": {
			title: "复验记录",
			recordFailure: "记录失败证据",
			recorded: "已记录复验",
			statusAwaiting: "待复验",
			statusPassed: "复验通过 · 待所有者确认",
			statusFailed: "复验仍未通过",
			statusAccepted: "所有者已确认解决",
			ownerHint: "复验通过仅是证据，原始问题是否解决只由所有者确认。",
			snapshotNote: "Git 与目录是运行时记录的快照，不代表已判定原因。",
			checkPassed: "复验通过",
			checkFailed: "复验仍未通过",
			confirmResolved: "所有者确认已解决",
			reopen: "重新打开复核",
			remove: "移除记录",
			confirmRemove: "确认移除",
			link: "关联为复验",
			linkLabel: "此 Shell 中更晚的运行",
			noCandidates: "先在此 Shell 中重新运行检查，再关联新的运行。",
			exit: (code: number) => `退出码 ${code}`,
			failureSide: "失败记录",
			checkSide: "复验",
			detached: "分离的 HEAD",
			noCommit: "尚无提交",
			dirty: "有未提交修改",
			clean: "工作区干净",
			gitReason: (reason: string): string => {
				if (reason === "missing-cwd") return "启动目录不可用";
				if (reason === "not-repo") return "不是 Git 仓库";
				if (reason === "git-missing") return "未找到 git";
				if (reason === "timeout") return "git 超时";
				if (reason === "failed") return "Git 检查失败";
				return "该次运行未记录 Git 快照";
			},
			gitUnavailable: (reason: string) => `Git 不可用：${reason}`,
			changeCwd: (from: string, to: string) => `目录 ${from} → ${to}`,
			changeUnknown: (details: string) =>
				details
					? `Git 状态不可用，无法判断两次运行之间的变化（${details}）`
					: "Git 状态不可用，无法判断两次运行之间的变化",
			sideReason: (side: string, reason: string) => `${side}：${reason}`,
			changeNone: "两次快照之间未发现记录的 Git 变化",
			changeContentNotCompared: "工作区仍有未提交修改，未比较文件内容",
			changeWorktree: "Git 工作区不同",
			changeBranch: (from: string, to: string) => `分支 ${from} → ${to}`,
			changeCommit: (from: string, to: string) => `提交 ${from} → ${to}`,
			changeWorkingTree: "工作区改动列表变化",
		},
	},
	"recheck",
);
