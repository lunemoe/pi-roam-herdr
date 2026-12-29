// The long-task notice texts: the settings rows, the ready/unknown chip labels and the optional desktop notice words.

import { herdrPlugin } from "./plugin.ts";

export const notifyMessages = herdrPlugin.messages(
	{
		en: {
			activityReady: "Awaiting collection",
			activityUnknown: "Status unknown",
			notify: "Long-task notifications",
			notifyHint:
				"Tell you when a long-running command finishes or fails. A notice shows only the shell name, status and duration, never command output.",
			notifyAfter: "Notify after",
			notifyAfterHint: "Commands running at least this long raise a completion or failure notice.",
			notifyDesktop: "Desktop notifications",
			notifyDesktopHint:
				"Off by default. Turning this on asks the browser for permission; notices never include command output.",
			notifyDesktopDenied:
				"Desktop notifications are not allowed. Allow them in the browser's site settings to turn this on.",
			notifyDesktopBlocked: "This browser blocks desktop notifications for this site.",
			notifyDesktopUnsupported: "This browser does not support desktop notifications.",
		},
		de: {
			activityReady: "Abholbereit",
			activityUnknown: "Status unbekannt",
			notify: "Benachrichtigungen für lange Aufgaben",
			notifyHint:
				"Melden, wenn ein lange laufender Befehl endet oder fehlschlägt. Eine Meldung nennt nur Shell-Name, Status und Dauer, nie die Befehlsausgabe.",
			notifyAfter: "Benachrichtigen nach",
			notifyAfterHint: "Befehle, die mindestens so lange laufen, lösen eine Abschluss- oder Fehlermeldung aus.",
			notifyDesktop: "Desktop-Benachrichtigungen",
			notifyDesktopHint:
				"Standardmäßig aus. Beim Einschalten fragt der Browser nach der Erlaubnis; Meldungen enthalten nie die Befehlsausgabe.",
			notifyDesktopDenied:
				"Desktop-Benachrichtigungen sind nicht erlaubt. Erlaube sie in den Website-Einstellungen des Browsers, um sie einzuschalten.",
			notifyDesktopBlocked: "Dieser Browser blockiert Desktop-Benachrichtigungen für diese Website.",
			notifyDesktopUnsupported: "Dieser Browser unterstützt keine Desktop-Benachrichtigungen.",
		},
		"zh-Hans": {
			activityReady: "等待收取",
			activityUnknown: "状态未知",
			notify: "长任务通知",
			notifyHint: "长任务命令结束或失败时提醒你。通知只显示 Shell 名称、状态和耗时，不包含命令输出。",
			notifyAfter: "通知阈值",
			notifyAfterHint: "运行时间达到该时长的命令结束后会发出完成或失败通知。",
			notifyDesktop: "桌面通知",
			notifyDesktopHint: "默认关闭。开启时会请求浏览器授权；通知不包含命令输出。",
			notifyDesktopDenied: "浏览器未允许桌面通知，请在浏览器网站设置中允许后再开启。",
			notifyDesktopBlocked: "当前浏览器已阻止此站点的桌面通知。",
			notifyDesktopUnsupported: "当前浏览器不支持桌面通知。",
		},
	},
	"notify",
);
