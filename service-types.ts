// Owner-visible dev service rows. Browser-safe: no Node imports.

/** How a managed service runs now: startup grace, healthy, unhealthy, failed before ready, or ended. */
export type ServiceState = "starting" | "running" | "unhealthy" | "start_failed" | "exited" | "stopped" | "unknown";

/** Whether the application probe accepted the service (pending during the startup grace). */
export type ServiceReadiness = "ready" | "pending" | "unhealthy" | "unknown";

/** A Pi Ports private forward attached to one verified listening port of a service. */
export type ServiceForward = {
	readonly id: string;
	readonly port: number;
	readonly name: string;
	readonly public: boolean;
	/** The owner's address while the carrier knows it; null until then. */
	readonly url: string | null;
	/** Always null: dev services attach private previews only. */
	readonly publicUrl: string | null;
	readonly openedAt: number;
};

/** One service as the owner's page lists it. */
export type ServiceView = {
	readonly id: string;
	readonly name: string;
	readonly shell: string;
	readonly session: string;
	readonly pane: string;
	readonly terminal: string;
	readonly cwd: string;
	readonly command: string;
	readonly declaredPort?: number;
	readonly healthPath: string;
	readonly createdAt: number;
	readonly startedAt?: number;
	readonly readyAt?: number;
	readonly stoppedAt?: number;
	readonly attempt: number;
	readonly state: ServiceState;
	readonly readiness: ServiceReadiness;
	readonly reason?: string;
	readonly exit: { readonly code: number | null; readonly signal: string | null; readonly at?: number } | null;
	/** Listening TCP ports of this service's verified process group (Linux /proc). Never parsed from output. */
	readonly verifiedPorts: readonly number[];
	readonly portVerification: "verified" | "unavailable";
	readonly verificationNote?: string;
	/** The verified port the application probe used, when any. */
	readonly probePort?: number;
	readonly health: { readonly ok: boolean; readonly status?: number; readonly error?: string } | null;
	/** The Herdr pane recorded for this service is no longer open with that terminal. */
	readonly detached: boolean;
	readonly forward?: ServiceForward;
};
