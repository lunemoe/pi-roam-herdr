import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { useEffect, useRef, useState } from "react";

export type AccessReason = "sign-in" | "forbidden";
export type ConnectionProblemKind = "offline" | "auth" | "error";
export type ConnectionProblem = {
	readonly kind: ConnectionProblemKind;
	readonly message: string;
	readonly code?: string;
	readonly reason?: AccessReason;
	readonly status?: number;
};
export class AccessDenied extends Error {
	readonly reason: AccessReason;
	readonly status?: number;
	constructor(message: string, reason: AccessReason = "sign-in", status?: number) {
		super(message);
		this.name = "AccessDenied";
		this.reason = reason;
		if (status !== undefined) this.status = status;
	}
}
export class RequestError extends Error {
	readonly code?: string;
	readonly detail?: Record<string, unknown>;
	constructor(message: string, code?: string, detail?: Record<string, unknown>) {
		super(message);
		this.name = "RequestError";
		if (code !== undefined) this.code = code;
		if (detail !== undefined) this.detail = detail;
	}
}
const OFFLINE_CODES = new Set(["server_not_running", "timeout", "offline", "econnrefused", "econnreset", "epipe"]);
const OFFLINE_MESSAGE =
	/no herdr server is (?:running|responding)|failed to connect to (?:running )?server|failed to connect to remote herdr|connection refused|connection reset|connection closed|broken pipe|timed out while connecting|socket hang up|fetch failed|failed to fetch|networkerror|load failed|aborted due to timeout/i;
/** Browser-safe classification: auth/permission failures, Herdr being down or unreachable, and everything else. */
export function connectionProblem(error: unknown, code?: string): ConnectionProblem {
	if (error instanceof AccessDenied)
		return {
			kind: "auth",
			reason: error.reason,
			message: error.message,
			...(error.status !== undefined ? { status: error.status } : {}),
		};
	const message = error instanceof Error ? error.message : String(error);
	const raw =
		typeof code === "string" && code
			? code
			: error instanceof RequestError && error.code
				? error.code
				: typeof (error as { code?: unknown } | null)?.code === "string"
					? ((error as { code: string }).code ?? undefined)
					: undefined;
	const offline = OFFLINE_CODES.has(raw ?? "") || OFFLINE_MESSAGE.test(message);
	return { kind: offline ? "offline" : "error", message, ...(raw ? { code: raw } : {}) };
}
/** True only when Herdr explicitly reports no server running, never for timeouts, auth or permission failures. */
export function serverNotRunning(problem: ConnectionProblem | undefined): boolean {
	if (!problem || problem.kind !== "offline") return false;
	if (problem.code === "server_not_running" || problem.code === "herdr_not_running") return true;
	return /no herdr server is running\b/i.test(problem.message);
}
type ResponseBody = Record<string, unknown>;
// Leave room for a snapshot (5 s) and a pane read (10 s). A stalled GET must not block all future polls.
export function readJson(address: string, signal: AbortSignal) {
	return requestJson(address, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
}

async function requestJson(address: string, init: RequestInit): Promise<ResponseBody> {
	// Pi Roam signs the current tab in with a bearer token. HTTP routes have no ambient cookie.
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	if (!token) throw new AccessDenied("Sign in to Pi Roam to connect to Herdr.", "sign-in");
	const headers = new Headers(init.headers);
	headers.set("Authorization", `Bearer ${token}`);
	const response = await fetch(address, { ...init, mode: "same-origin", redirect: "error", headers });
	if (response.status === 401)
		throw new AccessDenied("Sign in to Pi Roam to connect to Herdr.", "sign-in", response.status);
	if (response.status === 403)
		throw new AccessDenied("Only a Pi owner can access Herdr.", "forbidden", response.status);
	if (!response.ok)
		throw new RequestError(
			[String(response.status), response.statusText].filter(Boolean).join(" "),
			`http_${response.status}`,
		);
	const body = await response.json();
	if (body?.ok !== true) {
		const message = typeof body?.error === "string" ? body.error : "Unexpected response from Herdr";
		const code =
			typeof body?.errorCode === "string" ? body.errorCode : typeof body?.code === "string" ? body.code : undefined;
		throw new RequestError(message, code, body);
	}
	return body;
}
export function postJson(address: string, payload: ResponseBody, signal?: AbortSignal) {
	return requestJson(address, {
		method: "POST",
		signal,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
}

/** Keep at most one request in flight and coalesce refreshes during it. */
export function usePoll(address: string, interval: number, visible: boolean) {
	const [body, setBody] = useState<ResponseBody>();
	const [error, setError] = useState("");
	const [problem, setProblem] = useState<ConnectionProblem>();
	const refresh = useRef(() => {});
	useEffect(() => {
		if (!visible) return;
		const controller = new AbortController();
		let next = interval;
		let previous: string | undefined;
		let activeUntil = 0;
		let running = false;
		let again = false;
		let timer: ReturnType<typeof setTimeout>;
		const load = async () => {
			clearTimeout(timer);
			if (document.hidden || controller.signal.aborted) return;
			if (running) {
				again = true;
				return;
			}
			running = true;
			try {
				const data = await readJson(address, controller.signal);
				if (controller.signal.aborted) return;
				const value = typeof data.text === "string" ? data.text : JSON.stringify(data.snapshot ?? data);
				const changed = value !== previous;
				if (changed) {
					setBody(data);
					previous = value;
				}
				if (changed && typeof data.text === "string") activeUntil = Date.now() + 1600;
				next = Date.now() < activeUntil ? 260 : interval;
				setError("");
				setProblem(undefined);
			} catch (err) {
				if (controller.signal.aborted) return;
				if (err instanceof AccessDenied) {
					setBody(undefined);
					previous = undefined;
				}
				next = Math.min(15000, Math.max(1000, interval, next) * 2);
				setError(err instanceof Error ? err.message : String(err));
				setProblem(connectionProblem(err));
			} finally {
				running = false;
				if (!controller.signal.aborted && (again || next > 0)) timer = setTimeout(load, again ? 0 : next);
				again = false;
			}
		};
		refresh.current = () => {
			activeUntil = Date.now() + 1600;
			void load();
		};
		document.addEventListener("visibilitychange", load);
		window.addEventListener("online", load);
		void load();
		return () => {
			controller.abort();
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", load);
			window.removeEventListener("online", load);
		};
	}, [address, interval, visible]);
	return { body, error, problem, refresh };
}
