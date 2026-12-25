import { cloneElement, isValidElement } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { Link } from 'react-router';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/utils.js';

const solidPrimaryClasses =
  'bg-primary text-primary-foreground hover:shadow-[inset_0_0_0_2px_var(--primary-foreground)] active:shadow-[inset_0_0_0_3px_var(--primary-foreground)]';

const buttonVariants = cva(
  'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-4 py-2 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:border-transparent disabled:bg-disabled-background disabled:text-disabled-foreground disabled:shadow-none',
  {
    variants: {
      variant: {
        default: solidPrimaryClasses,
        primary: solidPrimaryClasses,
        secondary:
          'bg-secondary-background text-secondary-foreground hover:bg-surface-hover hover:text-foreground active:bg-surface-active active:text-foreground',
        outline:
          'border border-border-interactive bg-surface text-foreground hover:bg-surface-hover active:bg-surface-active',
        ghost: 'bg-transparent text-foreground hover:bg-surface-hover active:bg-surface-active',
        destructive:
          'bg-destructive text-destructive-foreground hover:shadow-[inset_0_0_0_2px_var(--destructive-foreground)] active:shadow-[inset_0_0_0_3px_var(--destructive-foreground)]',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

// asChild supports a native button, anchor, or React Router Link with a to prop.
export function Button({
  asChild = false,
  className,
  variant,
  loading = false,
  disabled = false,
  children,
  ...props
}) {
  const classes = cn(buttonVariants({ variant }), className);
  const blocked = disabled || loading;
  if (!asChild) {
    return (
      <button
        className={classes}
        {...props}
        disabled={blocked}
        aria-busy={loading || props['aria-busy'] || undefined}
      >
        {children}
      </button>
    );
  }
  if (!isValidElement(children)) throw new Error('Button asChild requires one element');
  const nativeButton = children.type === 'button';
  const link = children.type === 'a' || children.type === Link;
  if (!blocked)
    return (
      <Slot className={classes} {...props}>
        {children}
      </Slot>
    );
  if (!nativeButton && !link)
    throw new Error('Blocked Button asChild supports a native button, anchor or Router Link');
  if (nativeButton) {
    const child = cloneElement(children, { disabled: true, 'aria-busy': loading || undefined });
    return (
      <Slot className={classes} {...props} disabled aria-busy={loading || undefined}>
        {child}
      </Slot>
    );
  }
  const prevent = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  // Anchors activate on Enter. Tab and Escape must reach the browser and dialog.
  const preventLinkActivation = (event) => {
    if (event.key === 'Enter') prevent(event);
  };
  // Radix Slot runs child handlers first and then parent handlers. Remove both
  // sets while blocked, then install the guard directly on the child.
  const childHandlers = Object.fromEntries(
    Object.keys(children.props)
      .filter((key) => /^on[A-Z]/.test(key))
      .map((key) => [key, undefined]),
  );
  const child = cloneElement(children, {
    ...childHandlers,
    onClick: prevent,
    onClickCapture: prevent,
    onKeyDownCapture: preventLinkActivation,
    onKeyUpCapture: preventLinkActivation,
    onAuxClick: prevent,
    onAuxClickCapture: prevent,
    onPointerDownCapture: prevent,
    onPointerUpCapture: prevent,
    onMouseDownCapture: prevent,
    onMouseUpCapture: prevent,
    onTouchStartCapture: prevent,
    onTouchEndCapture: prevent,
    'aria-disabled': true,
    'aria-busy': loading || undefined,
  });
  const safeProps = Object.fromEntries(
    Object.entries(props).filter(([key]) => !/^on[A-Z]/.test(key)),
  );
  return (
    <Slot
      className={cn(
        classes,
        'border-transparent bg-disabled-background text-disabled-foreground shadow-none hover:bg-disabled-background hover:text-disabled-foreground hover:shadow-none active:bg-disabled-background active:shadow-none',
      )}
      {...safeProps}
    >
      {child}
    </Slot>
  );
}
