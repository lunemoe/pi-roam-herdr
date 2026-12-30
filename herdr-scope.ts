// The Herdr target of the work at hand: a conversation's tools run under the target their Pi machine resolves to, and
// every Herdr CLI call, lock, control file, link store and run directory below reads it. Server routes and page calls
// run without a scope and keep using the process environment (the local Herdr or an explicit deployment-wide
// PI_HERDR_MACHINE). The context is per async call, so concurrent conversations on different machines never mix.

import { AsyncLocalStorage } from "node:async_hooks";

export type HerdrTarget =
	| {
			readonly kind: "local";
			readonly machine: string | null;
			readonly env: NodeJS.ProcessEnv;
			readonly key: string;
	  }
	| {
			readonly kind: "remote";
			readonly machine: string | null;
			readonly profile: string;
			readonly label?: string;
			readonly legacy?: boolean;
			readonly env: NodeJS.ProcessEnv;
			readonly key: string;
	  };

export type HerdrScope = { readonly env: NodeJS.ProcessEnv; readonly target: HerdrTarget };

const scope = new AsyncLocalStorage<HerdrScope>();

/** The environment of the active Herdr target, or this process's own environment outside a tool call. */
export function activeEnv(): NodeJS.ProcessEnv {
	return scope.getStore()?.env ?? process.env;
}

/** The active target, when a tool call resolved one. */
export function activeTarget(): HerdrTarget | undefined {
	return scope.getStore()?.target;
}

/** Runs `task` with `target` as the Herdr target for every nested Herdr call and target-scoped state. */
export function withHerdrTarget<T>(target: HerdrTarget, task: () => Promise<T>): Promise<T> {
	return scope.run({ env: target.env, target }, task);
}
