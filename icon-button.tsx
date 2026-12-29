import type { ReactNode } from "react";
import s from "./panel.module.css";
export function IconButton({
	label,
	children,
	active,
	onClick,
	disabled,
	title,
	popup,
	expanded,
}: {
	label: string;
	children: ReactNode;
	active?: boolean;
	disabled?: boolean;
	title?: string;
	popup?: "menu" | "listbox" | "dialog";
	expanded?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			className={s.icon}
			aria-label={label}
			title={title ?? label}
			disabled={disabled}
			aria-pressed={popup === undefined ? active : undefined}
			aria-haspopup={popup}
			aria-expanded={popup === undefined ? undefined : expanded}
			onClick={onClick}
		>
			{children}
		</button>
	);
}
