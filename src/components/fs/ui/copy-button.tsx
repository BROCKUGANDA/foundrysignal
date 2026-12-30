"use client";

import * as React from "react";
import { Button, type ButtonProps } from "./button";
import { Icon } from "@/components/fs/brand/glyphs";
import { toast } from "./toast";
import { absoluteUrl, writeClipboard } from "@/lib/client/clipboard";

/**
 * CopyButton — icon (or icon+label) control with honest clipboard feedback.
 *
 * Success flips the icon to a check for 1.5s and emits a toast; failure emits
 * an error toast and never claims the value was copied.
 */
export interface CopyButtonProps {
  value: string | (() => string);
  /** Full accessible label, e.g. "Copy dossier link". */
  label: string;
  successMessage?: string;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  showLabel?: boolean;
  className?: string;
}

export function CopyButton({
  value,
  label,
  successMessage,
  variant = "ghost",
  size = "icon-sm",
  showLabel = false,
  className,
}: CopyButtonProps) {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const onCopy = async () => {
    const resolved = typeof value === "function" ? value() : value;
    if (!resolved) return;
    const ok = await writeClipboard(resolved);
    if (!ok) {
      toast.error("Clipboard unavailable", { description: "Copy the value manually." });
      return;
    }
    setCopied(true);
    toast.success(successMessage ?? "Copied");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setCopied(false);
      timer.current = null;
    }, 1500);
  };

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={() => void onCopy()}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      className={className}
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
      {showLabel ? <span>{copied ? "Copied" : label}</span> : null}
    </Button>
  );
}

export interface CopyLinkButtonProps extends Omit<CopyButtonProps, "value"> {
  /** Canonical app-relative path, e.g. sectionToPath("dossier", { slug }). */
  path: string;
}

export function CopyLinkButton({ path, ...props }: CopyLinkButtonProps) {
  return <CopyButton {...props} value={() => absoluteUrl(path, window.location.origin)} />;
}
