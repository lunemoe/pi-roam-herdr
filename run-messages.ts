// The command history bar's texts: the collapsible preview of local commands in a shell terminal.

import { herdrPlugin } from "./plugin.ts";

export const runMessages = herdrPlugin.messages(
	{
		en: {
			title: "Command history",
			toggle: "Show or hide command history",
			summary: (count: number) => (count === 1 ? "1 command" : `${count} commands`),
			running: "Running",
			pending: "Pending",
			completed: "Completed",
			interrupted: "Interrupted",
			exited: "Exited",
			exit: (code: number) => `exit ${code}`,
			duration: "Duration",
			/** `bytes`: raw bytes of earlier output omitted from the preview, not characters. */
			skipped: (bytes: number) => `${bytes} earlier bytes not shown`,
			noOutput: "No output yet",
			previewHint:
				"Review the text before adding it to the selected conversation draft. You choose when to send it.",
			draftText: "Text to add to the draft",
			draftUnavailable: "Open the selected conversation to add this to its draft.",
		},
		de: {
			title: "Befehlsverlauf",
			toggle: "Befehlsverlauf ein- oder ausblenden",
			summary: (count: number) => (count === 1 ? "1 Befehl" : `${count} Befehle`),
			running: "Läuft",
			pending: "Ausstehend",
			completed: "Abgeschlossen",
			interrupted: "Unterbrochen",
			exited: "Beendet",
			exit: (code: number) => `Exit-Code ${code}`,
			duration: "Dauer",
			skipped: (bytes: number) => `${bytes} frühere Bytes nicht angezeigt`,
			noOutput: "Noch keine Ausgabe",
			previewHint:
				"Vor dem Einfügen in den Entwurf der ausgewählten Unterhaltung prüfen. Du entscheidest, wann du die Nachricht sendest.",
			draftText: "Text für den Entwurf",
			draftUnavailable: "Öffne die ausgewählte Unterhaltung, um den Text zum Entwurf hinzuzufügen.",
		},
		"zh-Hans": {
			title: "命令记录",
			toggle: "展开或收起命令记录",
			summary: (count: number) => `${count} 条命令`,
			running: "运行中",
			pending: "等待中",
			completed: "已完成",
			interrupted: "已中断",
			exited: "已退出",
			exit: (code: number) => `退出码 ${code}`,
			duration: "耗时",
			/** `bytes`：被截掉的更早输出按原始字节计数，不是字符数。 */
			skipped: (bytes: number) => `更早的 ${bytes} 字节未显示`,
			noOutput: "暂无输出",
			previewHint: "确认后将内容加入所选对话的草稿，消息由你手动发送。",
			draftText: "要加入草稿的文本",
			draftUnavailable: "请先打开目标对话，再将引用添加到草稿。",
		},
	},
	"runs",
);
