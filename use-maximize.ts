import { type RefObject, useLayoutEffect, useState } from "react";

/** Lift the existing panel into the browser's top layer without reparenting its terminal or input. */
export function useMaximize(root: RefObject<HTMLElement | null>) {
	const [maximized, setMaximized] = useState(false);
	useLayoutEffect(() => {
		const node = root.current;
		if (!node || !maximized) return;
		// A manual popover escapes the host sidebar's containment and stays inside the browser window.
		if (typeof node.showPopover !== "function") return;
		node.popover = "manual";
		node.showPopover();
		return () => {
			if (node.matches(":popover-open")) node.hidePopover();
			node.removeAttribute("popover");
		};
	}, [maximized, root]);
	return { maximized, toggleMaximize: () => setMaximized((v) => !v), restore: () => setMaximized(false) };
}
