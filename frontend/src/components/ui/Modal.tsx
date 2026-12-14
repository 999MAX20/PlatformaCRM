import { Dialog } from "./Overlay";

export function Modal({
  title,
  open,
  onClose,
  children,
  size,
  className,
  bodyClassName,
  closeOnBackdrop,
  closeLabel,
  testId,
  focusReturnId,
  footer,
  headerActions,
  backdropClassName,
  fitVisualViewport,
}: {
  title: React.ReactNode;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  bodyClassName?: string;
  closeOnBackdrop?: boolean;
  closeLabel?: string;
  testId?: string;
  focusReturnId?: string;
  footer?: React.ReactNode;
  headerActions?: React.ReactNode;
  backdropClassName?: string;
  fitVisualViewport?: boolean;
}) {
  return (
    <Dialog
      title={title}
      open={open}
      onClose={onClose}
      size={size}
      className={className}
      bodyClassName={bodyClassName}
      closeOnBackdrop={closeOnBackdrop}
      testId={testId}
      closeLabel={closeLabel}
      focusReturnId={focusReturnId}
      footer={footer}
      headerActions={headerActions}
      backdropClassName={backdropClassName}
      fitVisualViewport={fitVisualViewport}
    >
      {children}
    </Dialog>
  );
}
