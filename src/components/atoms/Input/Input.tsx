import type { InputHTMLAttributes } from "react";
import "./Input.css";

// Mark an error with aria-invalid and point aria-describedby at the message, so it is announced too.
export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={className ? `input ${className}` : "input"} />;
}
