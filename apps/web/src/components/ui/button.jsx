import { Slot } from '@radix-ui/react-slot';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/utils.js';

const solidPrimaryClasses =
  'bg-primary text-primary-foreground hover:shadow-[inset_0_0_0_2px_var(--primary-foreground)] active:shadow-[inset_0_0_0_3px_var(--primary-foreground)]';

const buttonVariants = cva(
  'inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:border-transparent disabled:bg-disabled-background disabled:text-disabled-foreground disabled:shadow-none',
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

export function Button({ asChild = false, className, variant, ...props }) {
  const Component = asChild ? Slot : 'button';
  return <Component className={cn(buttonVariants({ variant }), className)} {...props} />;
}
