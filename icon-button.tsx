import type { ReactNode } from "react";
import s from "./panel.module.css";
export function IconButton({
	label,
	children,
	active,
	onClick,
	disabled,
}: {
	label: string;
	children: ReactNode;
	active?: boolean;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			className={s.icon}
			aria-label={label}
			title={label}
			disabled={disabled}
			aria-pressed={active}
			onClick={onClick}
		>
			{children}
		</button>
	);
}
