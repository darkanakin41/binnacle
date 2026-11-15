import type { ComponentProps } from "react";
import "./Button.css";

type Props = ComponentProps<"button"> & {
  variant?: "default" | "primary" | "ghost" | "danger";
  size?: "md" | "sm";
  loading?: boolean;
};

// Loading disables the button so a slow action is not sent twice.
export function Button({ variant = "default", size = "md", loading = false, disabled, className, ...rest }: Props) {
  return (
    <button
      type="button"
      {...rest}
      className={["btn", variant, size, className].filter(Boolean).join(" ")}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    />
  );
}
