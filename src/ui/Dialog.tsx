import * as RD from "@radix-ui/react-dialog";
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { X } from "@phosphor-icons/react";
import { IconButton } from "./IconButton";
import "./Dialog.scss";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Action row, right-aligned (e.g. Cancel + primary Button). */
  footer?: ReactNode;
  /**
   * `lg` is for forms: wider, higher on screen; `xl` is for forms with embedded lists and code. The body scrolls when it
   * doesn't fit. `window` covers the window 48 in from each edge (Settings, design §6.1): its body lays out and scrolls
   * its own content.
   */
  size?: "md" | "lg" | "xl" | "window";
  /** The Close button's name, when "Close" alone doesn't say what closes ("Close settings"). */
  closeLabel?: string;
  className?: string;
  /** Radix's focus return on close: `preventDefault()` when the caller has already moved focus somewhere else. */
  onCloseAutoFocus?: (e: Event) => void;
  /**
   * No header, no body box: the caller draws and places the panel through `className` and `style` (⌘K drops from the
   * chrome bar field, design §6.3). The title still names the dialog, hidden. Focus goes where the children put it.
   */
  bare?: boolean;
  style?: CSSProperties;
}

/** Modal on Radix: hairline border, `--surface` panel, Esc closes. */
export function Dialog({ open, onOpenChange, title, description, children, footer, size = "md", className, onCloseAutoFocus, closeLabel = "Close", bare = false, style }: DialogProps) {
  // The open animation's clock starts when the panel is styled, but a heavy body (⌘K search) can hold the first paint
  // back for most of it: the panel would first appear nearly settled. Rewind both animations on the frame that paints.
  const overlayRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      for (const el of [overlayRef.current, contentRef.current]) {
        el?.getAnimations?.().forEach((a) => {
          a.currentTime = 0;
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <RD.Portal>
        {/* Overlay and panel share one layer, so a dialog opened from a dialog (a delete confirm) dims the one below. */}
        <RD.Overlay ref={overlayRef} className={cx("raven-overlay dialog-overlay", `dialog-overlay--${size}`)} />
        {bare ? (
          <RD.Content
            ref={contentRef}
            aria-describedby={undefined}
            {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
            // The children focus their own first field.
            onOpenAutoFocus={(e) => e.preventDefault()}
            className={cx("raven-dialog", className)}
            style={style}
          >
            <RD.Title hidden>{title}</RD.Title>
            {children}
          </RD.Content>
        ) : (
          <RD.Content
            ref={contentRef}
            {...(description ? {} : { "aria-describedby": undefined })}
            {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
            // Radix hides the rest of the page from assistive tech; the window-sized one says it outright (design §6.1).
            {...(size === "window" ? { "aria-modal": true } : {})}
            // Start on the first control in the body or footer, never the Close button: its tooltip would
            // open on focus and swallow the first Esc.
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              const root = e.currentTarget as HTMLElement;
              const first = root.querySelector<HTMLElement>(
                "[data-popup-bounds] :is(input,textarea,select,button,[href],[tabindex]):not([tabindex='-1']):not(:disabled), footer :is(button,[href],input):not(:disabled)",
              );
              (first ?? root).focus();
            }}
            className={cx("raven-dialog dialog", `dialog--${size}`, className)}
          >
            <header className="dialog__header">
              <div className="dialog__heading">
                <RD.Title className="dialog__title">{title}</RD.Title>
                {description && (
                  <RD.Description className="dialog__description">{description}</RD.Description>
                )}
              </div>
              <RD.Close asChild>
                <IconButton icon={X} label={closeLabel} shortcut="Esc" />
              </RD.Close>
            </header>
            {children !== undefined && <div data-popup-bounds="" className="dialog__body">{children}</div>}
            {footer && <footer className="dialog__footer">{footer}</footer>}
          </RD.Content>
        )}
      </RD.Portal>
    </RD.Root>
  );
}
